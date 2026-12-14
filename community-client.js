/* instApped Community data client. */
(function(){
 const tokenKey="ic_session";
 const OFFLINE="Can't connect right now. Check your internet connection and try again.";
 const GENERIC="Something went wrong. Please try again in a moment.";
 const token=()=>localStorage.getItem(tokenKey)||"";
 async function call(path,{method="GET",body,auth=true,form}={}){const headers={};if(auth&&token())headers.authorization="Bearer "+token();if(body!==undefined)headers["content-type"]="application/json";const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),20000);let r;try{r=await fetch((window.IC_API_URL||"").replace(/\/$/,"")+"/api/"+path,{method,headers,body:form||(body!==undefined?JSON.stringify(body):undefined),signal:controller.signal})}catch(e){clearTimeout(timer);return {data:null,error:{message:OFFLINE,network:true}}}finally{clearTimeout(timer)}let data={};try{data=await r.json()}catch{};if(r.ok)return {data,error:null};if(r.status===401&&auth&&path!=="auth/login")localStorage.removeItem(tokenKey);const msg=r.status>=500?GENERIC:(data?.error?.message||data?.error||GENERIC);return {data:null,error:{message:String(msg),status:r.status}}}
 function createClient(url){window.IC_API_URL=url;const auth={
  async signInWithPassword({email,password}){const r=await call("auth/login",{method:"POST",body:{email,password},auth:false});if(r.data?.session?.access_token)localStorage.setItem(tokenKey,r.data.session.access_token);return r},
  async signUp({email,password,options}){const r=await call("auth/signup",{method:"POST",body:{email,password,display_name:options?.data?.display_name},auth:false});if(r.data?.session?.access_token)localStorage.setItem(tokenKey,r.data.session.access_token);return r},
  async signOut(){localStorage.removeItem(tokenKey);return {error:null}},
  async getSession(){const r=await call("auth/session");return {data:{session:r.data?.user?{user:r.data.user,access_token:token()}:null},error:r.error}},
  async resetPasswordForEmail(email){return call("auth/reset",{method:"POST",body:{email},auth:false})},
  async confirmReset(token,password){const r=await call("auth/reset/confirm",{method:"POST",body:{token,password},auth:false});if(r.data?.session?.access_token)localStorage.setItem(tokenKey,r.data.session.access_token);return r},
  async verifyEmail(token){return call("auth/verify",{method:"POST",body:{token},auth:false})},
  async resendVerify(){return call("auth/verify/resend",{method:"POST",body:{}})},
  async changePassword(current_password,new_password){const r=await call("auth/password",{method:"POST",body:{current_password,new_password}});if(r.data?.session?.access_token)localStorage.setItem(tokenKey,r.data.session.access_token);return r},
  async signInWithGoogle(credential){const r=await call("auth/google",{method:"POST",body:{credential},auth:false});if(r.data?.session?.access_token)localStorage.setItem(tokenKey,r.data.session.access_token);return r},
  async signOutEverywhere(){const r=await call("auth/logout",{method:"POST",body:{everywhere:true}});if(!r.error)localStorage.removeItem(tokenKey);return r}
 };
 function query(table){let action="GET",payload=null,filters=[],orderBy="",selectStr="*",single=false,orFilter="";const q={select(s){selectStr=s;return this},eq(k,v){filters.push([k,"eq",v]);return this},neq(k,v){filters.push([k,"neq",v]);return this},or(s){orFilter=s;return this},order(k,o={}){orderBy=k+"."+(o.ascending===false?"desc":"asc");return this},insert(v){action="POST";payload=v;return this},update(v){action="PATCH";payload=v;return this},delete(){action="DELETE";return this},single(){single=true;return this.run()},maybeSingle(){single=true;return this.run()},then(a,b){return this.run().then(a,b)},async run(){let qs=new URLSearchParams();qs.set("select",selectStr);filters.forEach(([k,op,v])=>qs.set(k,op+"."+v));if(orderBy)qs.set("order",orderBy);if(orFilter)qs.set("or",orFilter);let path="db/"+table+(action==="GET"?"?"+qs.toString():"?"+qs.toString());const r=await call(path,{method:action,body:(action==="POST"||action==="PATCH")?payload:undefined});if(r.error)return r;let data=r.data?.data??[];if(single){if(Array.isArray(data))data=data[0]||null;return {data,error:null}}return {data,error:null}}};return q}
 async function uploadIcon(file){const form=new FormData();form.append("file",file);const r=await call("storage/icon",{method:"POST",form});return {data:r.data,error:r.error}}
 async function get(path){const r=await call(path);return {data:r.data,error:r.error}}
 async function post(path,body){const r=await call(path,{method:"POST",body:body||{}});return {data:r.data,error:r.error}}
 return {createClient,from:query,auth,uploadIcon,get,post,storage:{from(bucket){return {async upload(path,file){const form=new FormData();form.append("file",file);form.append("app_id",path.split("/")[1]);const r=await call("storage/upload",{method:"POST",form});return {data:r.data,error:r.error}},async createSignedUrl(path){const appId=path.split("/")[1];const r=await call("storage/signed-url",{method:"POST",body:{app_id:appId}});return {data:{signedUrl:r.data?.download_url},error:r.error||(!r.data?.download_url?{message:"This build isn't available right now."}:null)}}}}},async rpc(name,args){const r=await call("rpc/"+name,{method:"POST",body:args});return {data:r.data?.data,error:r.error}}};
 }
 window.Community={createClient};
})();