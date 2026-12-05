import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { stripe } from './stripe.ts'

// Caution en ligne = empreinte bancaire Stripe : le montant est autorisé sur la carte du client
// mais pas débité (capture manuelle). Stripe ne garde une autorisation que 7 jours environ :
// le lien n'est donc proposé qu'à partir de la veille du départ, pour couvrir la location.

const SITE_URL = Deno.env.get('SITE_URL')!
export const HOLD_DAYS = 7
const DAYS_BEFORE_START = 1

export type CautionOutcome =
  | { state: 'not_required' }
  | { state: 'secured' }
  | { state: 'released' }
  | { state: 'captured' }
  | { state: 'too_early'; availableFrom: string }
  | { state: 'link'; link: string }

// Date du jour à Paris, au format AAAA-MM-JJ
export function todayInParis(): string {
  return new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date())
}

export function cautionAvailableFrom(startDate: string): string {
  const date = new Date(`${startDate}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() - DAYS_BEFORE_START)
  return date.toISOString().slice(0, 10)
}

async function update(supabaseAdmin: SupabaseClient, reservationId: string, values: Record<string, unknown>) {
  const { error } = await supabaseAdmin.from('reservations').update(values).eq('id', reservationId)
  if (error) throw new Error(`Mise à jour de la caution impossible : ${error.message}`)
}

// Enregistre une empreinte devenue active (appelé par le webhook et par la vérification ci-dessous)
export async function markCautionAuthorized(
  supabaseAdmin: SupabaseClient,
  reservationId: string,
  paymentIntentId: string,
  authorizedAt: Date
): Promise<void> {
  await update(supabaseAdmin, reservationId, {
    caution_status: 'accepted',
    caution_payment_intent_id: paymentIntentId,
    caution_authorized_at: authorizedAt.toISOString(),
  })
}

export async function ensureCautionLink(supabaseAdmin: SupabaseClient, reservation: any): Promise<CautionOutcome> {
  if (reservation.caution_method !== 'online' || !reservation.caution_amount) {
    return { state: 'not_required' }
  }
  if (reservation.caution_status === 'released') return { state: 'released' }
  if (reservation.caution_status === 'captured') return { state: 'captured' }
  if (reservation.caution_status === 'accepted') return { state: 'secured' }

  const availableFrom = cautionAvailableFrom(reservation.start_date)
  if (todayInParis() < availableFrom) return { state: 'too_early', availableFrom }

  // Un lien déjà créé et encore valable est réutilisé ; une empreinte déjà faite est enregistrée
  if (reservation.caution_session_id && reservation.caution_status === 'requested') {
    try {
      const session = await stripe.checkout.sessions.retrieve(reservation.caution_session_id, {
        expand: ['payment_intent'],
      })
      const intent = session.payment_intent as { id: string; status: string; created: number } | null
      if (intent?.status === 'requires_capture') {
        await markCautionAuthorized(supabaseAdmin, reservation.id, intent.id, new Date(intent.created * 1000))
        return { state: 'secured' }
      }
      if (session.status === 'open' && session.url) return { state: 'link', link: session.url }
    } catch (err) {
      console.error('Session de caution existante illisible, création d\'une nouvelle :', err)
    }
  }

  const vehicleName = reservation.vehicles?.name ?? 'Véhicule'
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: reservation.email,
    line_items: [{
      price_data: {
        currency: 'eur',
        unit_amount: Math.round(Number(reservation.caution_amount) * 100),
        product_data: {
          name: `Caution — ${vehicleName} (${reservation.start_date} au ${reservation.end_date})`,
          description: 'Empreinte bancaire : le montant est bloqué sur votre carte, pas débité.',
        },
      },
      quantity: 1,
    }],
    payment_intent_data: {
      capture_method: 'manual',
      description: `Caution — ${vehicleName}`,
      metadata: { reservation_id: reservation.id, kind: 'caution' },
    },
    metadata: { reservation_id: reservation.id, kind: 'caution' },
    success_url: `${SITE_URL}/paiement/succes?type=caution`,
    cancel_url: `${SITE_URL}/paiement/annule?type=caution`,
  })

  await update(supabaseAdmin, reservation.id, {
    caution_status: 'requested',
    caution_session_id: session.id,
    caution_link: session.url,
  })

  return { state: 'link', link: session.url! }
}
