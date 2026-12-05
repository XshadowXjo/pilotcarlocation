import Stripe from 'npm:stripe@17'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!, {
  httpClient: Stripe.createFetchHttpClient(),
})
const cryptoProvider = Stripe.createSubtleCryptoProvider()
const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET')!

const supabaseAdmin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

// Événements à cocher dans Stripe pour ce webhook :
//  - checkout.session.completed : acompte payé, ou empreinte de caution faite
//  - payment_intent.canceled : empreinte de caution expirée (ou annulée)

function failure(message: string): Response {
  console.error(message)
  return new Response(message, { status: 500 })
}

async function handleSessionCompleted(session: Stripe.Checkout.Session): Promise<Response | null> {
  const reservationId = session.metadata?.reservation_id
  if (!reservationId) return null

  if (session.metadata?.kind === 'caution') {
    const intentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
    if (!intentId) return null
    const intent = await stripe.paymentIntents.retrieve(intentId)
    if (intent.status !== 'requires_capture') return null

    const { error } = await supabaseAdmin
      .from('reservations')
      .update({
        caution_status: 'accepted',
        caution_payment_intent_id: intent.id,
        caution_authorized_at: new Date().toISOString(),
      })
      .eq('id', reservationId)
      .in('caution_status', ['none', 'requested', 'expired'])
    if (error) return failure(`Mise à jour de la caution échouée : ${error.message}`)
    return null
  }

  if (session.payment_status === 'paid') {
    const { error } = await supabaseAdmin
      .from('reservations')
      .update({ payment_status: 'deposit_paid' })
      .eq('id', reservationId)
    if (error) return failure(`Mise à jour du paiement échouée : ${error.message}`)
  }
  return null
}

// Une empreinte annulée sans passer par l'admin (expiration au bout de 7 jours) : on le signale
async function handleIntentCanceled(intent: Stripe.PaymentIntent): Promise<Response | null> {
  if (intent.metadata?.kind !== 'caution') return null

  const { error } = await supabaseAdmin
    .from('reservations')
    .update({ caution_status: 'expired' })
    .eq('caution_payment_intent_id', intent.id)
    .eq('caution_status', 'accepted')
  if (error) return failure(`Mise à jour de la caution échouée : ${error.message}`)
  return null
}

Deno.serve(async (req) => {
  const signature = req.headers.get('Stripe-Signature')
  if (!signature) return new Response('Signature manquante', { status: 400 })

  const body = await req.text()

  let event: Stripe.Event
  try {
    event = await stripe.webhooks.constructEventAsync(
      body,
      signature,
      webhookSecret,
      undefined,
      cryptoProvider
    )
  } catch (err) {
    console.error('Signature invalide :', err instanceof Error ? err.message : err)
    return new Response(`Signature invalide: ${err instanceof Error ? err.message : err}`, { status: 400 })
  }

  let problem: Response | null = null
  if (event.type === 'checkout.session.completed') {
    problem = await handleSessionCompleted(event.data.object as Stripe.Checkout.Session)
  } else if (event.type === 'payment_intent.canceled') {
    problem = await handleIntentCanceled(event.data.object as Stripe.PaymentIntent)
  }
  if (problem) return problem

  return new Response(JSON.stringify({ received: true }), {
    headers: { 'Content-Type': 'application/json' },
  })
})
