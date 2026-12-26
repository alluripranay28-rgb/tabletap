// This preload is used only by the disposable staging web process.
// No production auth, private database queries, writes, worker or service key.
const fs=require('node:fs');
const publication=JSON.parse(fs.readFileSync(process.env.STAGING_PUBLICATION,'utf8'));
// Preview the existing CMS indexing switch without persisting changes anywhere.
if(process.env.STAGING_SEO_OPT_IN==='1'){
  publication.snapshot.documents.seo={...publication.snapshot.documents.seo,index:true};
}
const db='https://jpqdsybyovomkaisrlmp.supabase.co';
const originalFetch=globalThis.fetch;
globalThis.fetch=async(input,init)=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
  const method=(init?.method??(typeof input==='object'?input.method:undefined)??'GET').toUpperCase();
  if(url.origin===db){
    if(method==='GET'&&url.pathname==='/rest/v1/website_publications') return Response.json(publication);
    if(method==='GET'&&url.pathname.startsWith('/auth/')) return Response.json({message:'No session'},{status:401});
    throw new Error('Blocked staging database operation');
  }
  if(url.hostname==='127.0.0.1'||url.hostname==='localhost')return originalFetch(input,init);
  throw new Error('Blocked non-local staging fetch');
};
