import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const password = process.env.PREVIEW_PASSWORD || '';
const usablePassword = password.length >= 24 && Buffer.byteLength(password) <= 512;
const cookieName = '__Host-elkrisha-preview';
const sessionSeconds = 8 * 60 * 60;
const template = readFileSync(new URL('./opening.html', import.meta.url), 'utf8');
const sign = value => createHmac('sha256', password).update(value).digest('hex');
const digest = value => createHash('sha256').update(value).digest();

function sessionCookie(value, lifetime) {
  return `${cookieName}=${value}; Path=/; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Strict`;
}

function signedIn(req) {
  if (!usablePassword) return false;
  const cookie = (req.headers.cookie || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const match = /^(\d{10})\.([0-9a-f]{64})$/.exec(cookie || '');
  if (!match || Number(match[1]) <= Math.floor(Date.now() / 1000)) return false;
  return timingSafeEqual(Buffer.from(match[2], 'hex'), Buffer.from(sign(match[1]), 'hex'));
}

function page(req, res, status, content) {
  const html = content ? template.replace(/<!-- Opening content -->[\s\S]*?<!-- End opening content -->/, () => content) : template;
  res.writeHead(status, {'Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(html)});
  res.end(req.method === 'HEAD' ? undefined : html);
}

function login(req, res, status = 200, message = '') {
  page(req, res, status, `<h1>Вход для команды</h1>
    <form method="post" action="/preview">
      <label for="password">Пароль для доступа</label>
      <input id="password" name="password" type="password" maxlength="512" autocomplete="current-password" required>
      ${message ? `<p class="error" role="alert">${message}</p>` : ''}
      <button>Открыть сайт</button>
    </form>
    <a href="/">Назад к афише</a>`);
}

export async function previewGate(req, res, path, readBody, rate) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Vary', 'Cookie');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const authenticated = signedIn(req);
  const viewing = req.method === 'GET' || req.method === 'HEAD';
  if (path === '/preview' && viewing) {
    if (authenticated) {
      page(req, res, 200, '<h1>Доступ открыт</h1><a href="/">Открыть сайт</a><a href="/admin">Панель управления</a><form method="post" action="/preview/logout"><button>Выйти из предпросмотра</button></form>');
    } else login(req, res);
    return true;
  }
  if ((path === '/preview' || path === '/preview/logout') && req.method === 'POST') {
    if (!rate(req,'preview-login',10)) login(req,res,429,'Слишком много попыток. Попробуйте через минуту.');
    else if (['cross-site','same-site'].includes(req.headers['sec-fetch-site'])) login(req,res,403,'Откройте страницу входа напрямую.');
    else if (path === '/preview/logout') {
      res.writeHead(303, {Location:'/', 'Set-Cookie':sessionCookie('',0)});
      res.end();
    } else if (!usablePassword) login(req,res,503,'Доступ для команды ещё не настроен.');
    else if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] || '')) login(req,res,415,'Откройте страницу входа и повторите попытку.');
    else {
      const body = await readBody(req,2048);
      const entered = new URLSearchParams(body.toString()).get('password') || '';
      if (!timingSafeEqual(digest(entered),digest(password))) login(req,res,401,'Неверный пароль.');
      else {
        const expires = String(Math.floor(Date.now() / 1000) + sessionSeconds);
        res.writeHead(303, {Location:'/', 'Set-Cookie':sessionCookie(expires+'.'+sign(expires),sessionSeconds)});
        res.end();
      }
    }
    return true;
  }
  if (authenticated) return false;
  if (path === '/' && viewing) page(req,res,200);
  else {
    res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});
    res.end(viewing && req.method !== 'HEAD' ? 'Страница не найдена' : undefined);
  }
  return true;
}
