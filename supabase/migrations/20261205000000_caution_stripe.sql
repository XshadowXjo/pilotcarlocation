-- Caution en ligne : Swikly est remplacé par une empreinte bancaire Stripe
-- (paiement autorisé mais non débité, capture manuelle).
--
-- caution_status : none | requested (lien envoyé) | accepted (empreinte active)
--                  | released (libérée) | captured (montant retenu) | expired (empreinte expirée)

alter table public.reservations rename column swikly_id to caution_session_id;

alter table public.reservations
  add column if not exists caution_payment_intent_id text,
  add column if not exists caution_authorized_at timestamptz,
  add column if not exists caution_captured_amount numeric;

create index if not exists reservations_caution_payment_intent_idx
  on public.reservations (caution_payment_intent_id);
