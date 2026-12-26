module.exports=function(source){
  const names=[...new Set([...source.matchAll(/\.([A-Za-z][A-Za-z0-9_-]*)/g)].map(m=>m[1]))];
  return 'export default '+JSON.stringify(Object.fromEntries(names.map(n=>[n,'tt-test-'+n])));
};
