export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-6 text-center">
      <h1 className="text-lg font-semibold text-ink-900">This code is not active</h1>
      <p className="mt-2 text-sm text-ink-600">
        The QR code on this table is not currently in use. Please ask a member of staff.
      </p>
    </main>
  );
}
