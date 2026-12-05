import { corsHeaders, json, errorResponse, createAdminClient, requireAdmin, HttpError } from '../_shared/http.ts'
import { stripe } from '../_shared/stripe.ts'

const supabaseAdmin = createAdminClient()

// Libération de la caution (annulation de l'empreinte Stripe) après la restitution du véhicule.
// Réservé aux administrateurs.
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    await requireAdmin(supabaseAdmin, req)

    const { reservationId } = await req.json()
    if (!reservationId) throw new HttpError(400, 'Réservation manquante')

    const { data: reservation, error } = await supabaseAdmin
      .from('reservations')
      .select('id, caution_method, caution_status, caution_payment_intent_id')
      .eq('id', reservationId)
      .maybeSingle()
    if (error) throw new Error(`Lecture de la réservation impossible : ${error.message}`)
    if (!reservation) throw new HttpError(404, 'Réservation introuvable')
    if (reservation.caution_method !== 'online' || !reservation.caution_payment_intent_id) {
      throw new HttpError(400, 'Aucune empreinte de caution pour cette réservation')
    }
    if (reservation.caution_status === 'released') return json({ released: true })

    // Stripe fait foi : on n'annule que ce qui est réellement bloqué
    const intent = await stripe.paymentIntents.retrieve(reservation.caution_payment_intent_id)
    if (intent.status === 'requires_capture') {
      await stripe.paymentIntents.cancel(intent.id)
    } else if (intent.status !== 'canceled') {
      throw new HttpError(400, `L'empreinte n'est plus active chez Stripe (statut : ${intent.status})`)
    }

    const { error: updateError } = await supabaseAdmin
      .from('reservations')
      .update({ caution_status: 'released' })
      .eq('id', reservationId)
    if (updateError) throw new Error(`Caution libérée mais statut non enregistré : ${updateError.message}`)

    return json({ released: true })
  } catch (err) {
    return errorResponse(err)
  }
})
