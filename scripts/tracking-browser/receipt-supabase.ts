// Browser fixture only. All server mutations are synthetic.
export function createClient() {
  return {
    rpc: async (name: string, args: unknown) => {
      const calls = JSON.parse(sessionStorage.getItem('receipt-rpc-calls') ?? '[]');
      calls.push({ name, args });
      sessionStorage.setItem('receipt-rpc-calls', JSON.stringify(calls));
      return { data: { submitted: true, opened: true }, error: null };
    },
  };
}
