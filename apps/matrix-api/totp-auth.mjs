import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function decodeBase32(value) {
  const clean = String(value || '').toUpperCase().replace(/=+$/,'').replace(/[^A-Z2-7]/g,'');
  let bits = '';
  for (const char of clean) bits += BASE32.indexOf(char).toString(2).padStart(5,'0');
  const bytes = [];
  for (let i=0;i+8<=bits.length;i+=8) bytes.push(parseInt(bits.slice(i,i+8),2));
  return Buffer.from(bytes);
}
function safeEqual(a,b) {
  const left=Buffer.from(String(a)); const right=Buffer.from(String(b));
  return left.length===right.length && timingSafeEqual(left,right);
}
function cookieValue(header,name) {
  for (const part of String(header||'').split(';')) {
    const index=part.indexOf('=');
    if(index<0) continue;
    if(part.slice(0,index).trim()===name) return decodeURIComponent(part.slice(index+1).trim());
  }
  return '';
}
function totpAt(secret, timestamp) {
  const key=decodeBase32(secret);
  if(!key.length) return '';
  const counter=Math.floor(timestamp/30000);
  const msg=Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const digest=createHmac('sha1',key).update(msg).digest();
  const offset=digest[digest.length-1]&15;
  const binary=((digest[offset]&127)<<24)|((digest[offset+1]&255)<<16)|((digest[offset+2]&255)<<8)|(digest[offset+3]&255);
  return String(binary%1000000).padStart(6,'0');
}
export function createTotpAuthenticator({ secret, sessionSecret, setupToken, now=()=>Date.now(), sessionTtlMs=8*60*60*1000, cookieName='radarmatrix_session' }={}) {
  const configured=Boolean(secret && decodeBase32(secret).length>=10 && sessionSecret && String(sessionSecret).length>=32);
  function verifyCode(code) {
    if(!configured || !/^\d{6}$/.test(String(code||''))) return false;
    const time=now();
    return [-1,0,1].some((step)=>safeEqual(totpAt(secret,time+step*30000),String(code)));
  }
  function sign(value) {
    return createHmac('sha256',sessionSecret).update(value).digest('base64url');
  }
  function createSession(code) {
    if(!verifyCode(code)) return null;
    const payload=Buffer.from(JSON.stringify({sub:'radarmatrix-admin',exp:now()+sessionTtlMs})).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }
  function authenticate(request) {
    if(!configured) return false;
    const token=cookieValue(request.headers.cookie,cookieName);
    const [payload,signature]=token.split('.');
    if(!payload||!signature||!safeEqual(sign(payload),signature)) return false;
    try { const claims=JSON.parse(Buffer.from(payload,'base64url').toString('utf8')); return claims.sub==='radarmatrix-admin' && Number(claims.exp)>now(); }
    catch { return false; }
  }
  function enrollment(request) {
    const supplied=request.headers['x-radarmatrix-setup-token'];
    if(!setupToken || !supplied || !safeEqual(setupToken,supplied) || !configured) return null;
    const label=encodeURIComponent('RADARMatrix: Administrator');
    const issuer=encodeURIComponent('RADARMatrix');
    return { secret, uri:`otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` };
  }
  const cookie=(token)=>`${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(sessionTtlMs/1000)}`;
  const clearCookie=()=>`${cookieName}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
  return { configured, verifyCode, createSession, authenticate, enrollment, cookie, clearCookie };
}
