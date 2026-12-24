export default function NotFound() {
  return (
    <main className="mx-auto max-w-md p-8 text-center">
      <h1 className="text-lg font-semibold text-ink-900">This receipt is not here</h1>
      <p className="mt-2 text-sm text-ink-600">
        The link may have been mistyped, or the receipt may have expired. The
        restaurant can send it again.
      </p>
    </main>
  );
}
