// The Community session stays on instapped.com. Only a read-only Aster grant leaves this page.
export function connectPage() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect Aster · instApped</title>
<style>body{max-width:540px;margin:10vh auto;padding:20px;font:16px/1.55 system-ui;background:#171627;color:#f4efff}button,a{display:inline-block;padding:10px 14px;border-radius:9px;background:#c9b9ff;color:#251b38;border:0;font:inherit;margin:5px 4px 5px 0}textarea{width:100%;height:6em}small{display:block}</style>
<h1>Connect Aster</h1><p id="intro"></p><strong id="match"></strong><p>Approve only a request you started. This edition can see your display name and the names of apps you own for seven days.</p>
<a href="/community/#/signin" target="_blank" rel="noopener">Sign in to Community with Google or email</a><button id="approve">Approve connection</button><p role="status" id="status"></p><section hidden id="result"><label>Paste this connection code back into Aster<textarea id="code" readonly></textarea></label><button id="copy">Copy code</button></section>
<script>
const q=new URLSearchParams(location.hash.slice(1)),challenge=q.get('challenge')||'',valid=/^[a-f0-9]{64}$/.test(challenge);
document.getElementById('intro').textContent='Request from '+(q.get('edition')||'Aster').slice(0,50);
document.getElementById('match').textContent=valid?'Match this request in Aster: '+challenge.slice(0,8):'Open this page from Aster to start a connection.';
const btn=document.getElementById('approve'),msg=document.getElementById('status');btn.disabled=!valid;
btn.onclick=async()=>{btn.disabled=true;try{const t=localStorage.getItem('ic_session');if(!t)throw Error('Sign in above, then return here and approve.');
 const r=await fetch('/community/api/aster/authorize',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+t},body:JSON.stringify({challenge})});if(!r.ok)throw Error(r.status===401?'Sign in to Community and return here.':'Connection could not be approved. Try again.');
 const d=await r.json();document.getElementById('code').value=d.grant;document.getElementById('result').hidden=false;msg.textContent='Approved for '+d.name+'.';
 }catch(e){msg.textContent=e.message}finally{btn.disabled=false}};
document.getElementById('copy').onclick=async()=>{const field=document.getElementById('code');try{await navigator.clipboard.writeText(field.value);msg.textContent='Code copied.'}catch{field.select();msg.textContent='Select and copy the code.'}};
</script></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer','x-frame-options':'DENY','content-security-policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
}
