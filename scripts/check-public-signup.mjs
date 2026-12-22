#!/usr/bin/env node
/* Public, read-only release smoke test. Run: node scripts/check-public-signup.mjs https://apsaudio.com.br */
const root=new URL(process.argv[2]||'https://apsaudio.com.br');
if(root.protocol!=='https:'||root.username||root.password)throw Error('Informe uma origem HTTPS, sem credenciais.');
const request=(url,opts={})=>fetch(url,{signal:AbortSignal.timeout(12000),cache:'no-store',...opts});
const checks=[];
async function check(name,run){try{await run();checks.push({name,ok:true});}catch(e){checks.push({name,ok:false,why:e.message});}}
function expect(condition,why){if(!condition)throw Error(why);}
async function page(path){const r=await request(new URL(path,root));expect(r.ok,'HTTP '+r.status);return r.text();}
function field(source,key){const m=source.match(new RegExp(key+'\\s*:\\s*([\'"])(.*?)\\1'));return m?.[2]||'';}
let cfg,api,key;
await check('Página de cadastro e botão Google',async()=>{const html=await page('/login.html');expect(/id=["']google["']/i.test(html)&&/\.auth\.signUp\(/.test(html),'Não encontrei o botão e o fluxo de cadastro.');});
await check('Autenticação pública configurada',async()=>{cfg=await page('/auth-config.js');const raw=field(cfg,'supabaseUrl');key=field(cfg,'publishableKey');expect(raw&&key,'A versão publicada não tem URL/chave pública de autenticação.');api=new URL(raw);expect(api.protocol==='https:'&&api.hostname.endsWith('.supabase.co')&&!api.username&&!api.password,'Endereço de autenticação inesperado.');if(key.startsWith('eyJ')){const info=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString());expect(info.role==='anon','Chave não é a chave pública anon.');}else{expect(key.startsWith('sb_publishable_'),'Chave não é uma chave publicável.');}});
await check('Cadastro por e-mail habilitado',async()=>{expect(api&&key,'Autenticação ainda não configurada.');const r=await request(new URL('/auth/v1/settings',api),{headers:{apikey:key}});expect(r.ok,'HTTP '+r.status+' ao consultar a configuração.');const s=await r.json();expect(s.disable_signup===false&&s.external?.email===true,'Cadastro ou provedor de e-mail não habilitado.');});
await check('Google redireciona para o provedor autorizado',async()=>{expect(api&&key,'Autenticação ainda não configurada.');const u=new URL('/auth/v1/authorize',api);u.searchParams.set('provider','google');u.searchParams.set('redirect_to',new URL('/auth-callback.html',root));const r=await request(u,{redirect:'manual',headers:{apikey:key}});expect([301,302,303,307,308].includes(r.status),'OAuth não iniciou (HTTP '+r.status+').');const loc=new URL(r.headers.get('location')||'/',u);expect(loc.origin==='https://accounts.google.com','Não redirecionou ao Google.');});
for(const [name,path,id] of [['Política de privacidade','/privacidade.html','aps-privacy'],['Página de exclusão de conta','/excluir-conta.html','aps-account-deletion']]) await check(name,async()=>{
  const r=await request(new URL(path,root),{redirect:'manual'});
  expect(r.ok,'HTTP '+r.status+' em '+path);
  expect((r.headers.get('content-type')||'').includes('text/html'),'URL não retornou uma página HTML.');
  const html=await r.text();
  expect(html.includes('id="'+id+'"'),'O endereço não retornou a página esperada.');
  expect(html.includes('data-release-state="ready"')&&!html.includes('data-release-state="draft"'),'Página em revisão, não apta para release.');
  if(id==='aps-account-deletion')expect(/data-aps-deletion-request="active"/.test(html),'Canal de solicitação não declarado como ativo.');
});
await check('Exclusão descoberta dentro do app',async()=>{const html=await page('/conta.html');expect(/href=["'](?:\.\/|\/)?excluir-conta\.html["']/i.test(html),'Sem atalho de exclusão na área da conta.');});
for(const x of checks)console.log((x.ok?'OK   ':'FALHA')+' | '+x.name+(x.why?' | '+x.why:''));
console.log('Ainda exige teste real: e-mail externo recebe confirmação e recuperação; Google conclui login; exclusão funciona e remove dados; dois usuários não veem dados um do outro.');
process.exitCode=checks.every(x=>x.ok)?0:1;
