import { NewPasswordForm } from './form';

/**
 * Where the emailed link lands.
 *
 * Supabase puts the recovery token in the URL fragment and the client
 * library exchanges it for a session before this form is used, which is why
 * there is no token handling here: by the time the person types a new
 * password they are already signed in as themselves, and updateUser is an
 * ordinary authenticated call.
 */
export default function ConfirmResetPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6">
      <h1 className="text-xl font-semibold tracking-tight text-ink-900">Choose a new password</h1>
      <p className="mt-1 text-sm text-ink-500">
        At least ten characters. Longer beats complicated.
      </p>
      <NewPasswordForm />
    </main>
  );
}
