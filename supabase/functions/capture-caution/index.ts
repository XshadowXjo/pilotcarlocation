import { corsHeaders, json, errorResponse, createAdminClient, requireAdmin, HttpError } from '../_shared/http.ts'
import { stripe } from '../_shared/stripe.ts'

const supabaseAdmin = createAdminClient()

// Retenue sur la caution (dommage, carburant, retard…) : débite tout ou partie de l'empreinte.
// Stripe libère automatiquement le reste. Une empreinte ne peut être débitée qu'une seule fois.
// Réservé aux administrateurs.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    await requireAdmin(supabaseAdmin, req)

    const { reservationId, amount } = await req.json()
    if (!reservationId) throw new HttpError(400, 'Réservation manquante')

    const amountEuros = Number(amount)
    if (!Number.isFinite(amountEuros) || amountEuros <= 0) throw new HttpError(400, 'Montant invalide')

    const { data: reservation, error } = await supabaseAdmin
      .from('reservations')
      .select('id, caution_method, caution_status, caution_amount, caution_payment_intent_id')
      .eq('id', reservationId)
      .maybeSingle()
    if (error) throw new Error(`Lecture de la réservation impossible : ${error.message}`)
    if (!reservation) throw new HttpError(404, 'Réservation introuvable')
    if (reservation.caution_method !== 'online' || !reservation.caution_payment_intent_id) {
      throw new HttpError(400, 'Aucune empreinte de caution pour cette réservation')
    }
    if (reservation.caution_status !== 'accepted') {
      throw new HttpError(400, "L'empreinte n'est pas active : rien ne peut être retenu")
    }
    if (amountEuros > Number(reservation.caution_amount)) {
      throw new HttpError(400, `Le montant dépasse la caution (${reservation.caution_amount} €)`)
    }

    const intent = await stripe.paymentIntents.retrieve(reservation.caution_payment_intent_id)
    if (intent.status !== 'requires_capture') {
      throw new HttpError(400, `L'empreinte n'est plus active chez Stripe (statut : ${intent.status})`)
    }

    const amountCents = Math.round(amountEuros * 100)
    await stripe.paymentIntents.capture(intent.id, { amount_to_capture: amountCents })

    const { error: updateError } = await supabaseAdmin
      .from('reservations')
      .update({ caution_status: 'captured', caution_captured_amount: amountCents / 100 })
      .eq('id', reservationId)
    if (updateError) throw new Error(`Montant retenu mais statut non enregistré : ${updateError.message}`)

    return json({ captured: amountCents / 100 })
  } catch (err) {
    return errorResponse(err)
  }
})
