import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { root, read } from './integrity.mjs';
import { normalize } from './settings.mjs';
import { profiles } from './desktop/scan.mjs';
import { assemble } from './engine/index.mjs';
import { syntheticDesktop } from './lab/preview.mjs';

const assets = new Map([['/', ['index.html','text/html']], ['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']]]);
const actions = ['init','save','doctor','start','activate','disable','rollback','uninstall'];
const csp = "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' blob:; worker-src blob:; " +
  "connect-src 'self'; frame-src 'self' about:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export async function serve(dispatch, check = () => {}) {
  const ticket = randomBytes(32).toString('hex');
  let timer, origin, active = 0, closing = false;
  const close = () => {
    closing = true;
    clearTimeout(timer);
    if (!active && server.listening) server.close();
  };
  function renew(ms) {
    clearTimeout(timer);
    if (!closing) timer = setTimeout(close, ms);
  }
  const server = createServer({requestTimeout:10000,headersTimeout:8000,maxHeaderSize:8192},async (req,res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control':'no-store',
        'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
        'Cross-Origin-Resource-Policy':'same-origin', 'Content-Security-Policy': csp,
      });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (closing || 'http://' + req.headers.host !== origin || req.socket.remoteAddress !== '127.0.0.1')
      return send(403,{ok:false});
    active++;
    try {
      const asset = assets.get(req.url);
      if (req.method === 'GET' && asset) {
        check();
        return send(200,read(join(root,'ui',asset[0])),asset[1]);
      }
      if (req.method !== 'POST' || !['/api','/preview'].includes(req.url) ||
          req.headers.origin !== origin || req.headers['x-session'] !== ticket ||
          req.headers['content-type']?.split(';')[0] !== 'application/json')
        return send(403,{ok:false});
      let body = '';
      for await (const chunk of req) {
        if (body.length+chunk.length>4096) return send(413,{ok:false});
        body += chunk;
      }
      const { action,settings } = JSON.parse(body);
      if (action === 'close') {
        send(200,{ok:true});
        return close();
      }
      renew(90000);
      if (action === 'heartbeat') return send(200,{ok:true});
      check();
      if (req.url === '/preview') {
        const profile = profiles.entries.find(x=>x.profile.appVersion===profiles.baseline).profile;
        const { source } = await assemble({...normalize(settings),followCodex:true},profile);
        check();
        return send(200,syntheticDesktop(source),'text/plain');
      }
      if (!actions.includes(action)) return send(400,{ok:false,code:'USAGE'});
      const result = await dispatch(action, settings);
      send(200,result);
      if (action==='uninstall' && result.ok) close();
    } catch (error) {
      send(400,{ok:false,code:error.code==='INVALID_SETTINGS'?error.code:'REQUEST_FAILED'});
    } finally {
      active--;
      if (closing) close();
    }
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok));
  origin = 'http://127.0.0.1:' + server.address().port;
  renew(90000);
  return {url:origin+'/#'+ticket,close};
}
