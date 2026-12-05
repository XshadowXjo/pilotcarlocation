import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'

export default function PaymentResultPage() {
  const { result } = useParams<{ result: string }>()
  const isSuccess = result === 'succes'
  const isCaution = useSearchParams()[0].get('type') === 'caution'

  return (
    <div className="bg-background text-foreground">
      <div className="mx-auto max-w-xl px-6 py-20 text-center">
        <h1 className="text-2xl font-bold uppercase tracking-wide">
          {isCaution ? (isSuccess ? 'Caution validée ✓' : 'Caution non validée') : isSuccess ? 'Paiement reçu ✓' : 'Paiement annulé'}
        </h1>
        <p className="mt-3 text-sm text-muted-foreground">
          {isCaution && isSuccess
            ? "Merci ! L'empreinte bancaire est faite : le montant est bloqué sur votre carte, mais pas débité."
            : isSuccess
            ? 'Merci ! Votre paiement a bien été pris en compte.'
            : "Aucun montant n'a été débité. Vous pouvez reprendre le paiement à tout moment depuis le lien reçu par e-mail."}
        </p>
        <Link to="/">
          <Button className="mt-6">Retour à l'accueil</Button>
        </Link>
      </div>
    </div>
  )
}