// Local-only synthetic Supabase publication. Never forward network calls.
const site = 'https://ci.invalid/storage/v1/object/public/website-media/site/';
const snapshot = {
  documents: {
    general: {site_name:'TableTap'},
    homepage: {headline:'Your guests order from the table. Your kitchen hears it at once.',
      subhead:'Guests read the menu, order and pay from their phones.',
      hero_image:site+'screens/guest-welcome.jpg', cta_label:'See what changes', cta_href:'#features'},
    header: {links:[{label:'What changes',href:'#features'},{label:'Questions',href:'#faq'}]},
    seo: {title:'TableTap – test publication', index: process.env.WEBSITE_TEST_INDEX === 'yes'},
    controls: {maintenance_mode: process.env.WEBSITE_TEST_MAINTENANCE === 'yes'},
    animations: {enabled:true},
  },
  features: [
    {id:'1',title:'Fewer things to get wrong',body:'Our features',category:'benefit',media_url:site+'brand/fewer-mistakes.webp'},
    {id:'journey-1',title:'Scan the table',body:'Open the menu',category:'journey'},
    {id:'journey-2',title:'Order food',body:'Send to kitchen',category:'journey'},
    {id:'2',title:'The kitchen hears it',body:'Our kitchen',category:'feature',media_url:'https://custom.invalid/custom.jpg'},
  ],
  legal_pages:[{id:'legal',slug:'privacy',title:'Privacy policy',body:'Published public privacy policy.',effective_from:null}],
  showcase:[{id:'video',title:'A real order',caption:'Animation',kind:'video',media_url:site+'flow/guest.gif',media_alt:'Demo recording'}],
  faqs:[{id:'faq',question:'Does it work?',answer:'Yes.'}],
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin === 'https://ci.invalid') {
    if (url.pathname === '/rest/v1/website_publications')
      return Response.json({version_no:1,published_at:'2026-01-01T00:00:00Z',snapshot});
    if (url.pathname.startsWith('/auth/'))
      return Response.json({message:'No session'},{status:401});
    throw new Error('Unexpected synthetic Supabase path: '+url.pathname);
  }
  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return originalFetch(input, init);
  throw new Error('Unexpected outbound request: '+url.origin);
};
