import { finishSignIn } from '@profullstack/coinpay-onboard/oauth';
import { saveOpenProfileContact, saveSignupProfile, validateProfile } from '@profullstack/profile';
import * as auth from '@r4ck/auth';
import { config } from '@r4ck/config';
import * as accounts from '@r4ck/db/accounts';
import { getCookie, setCookie } from 'hono/cookie';
import {
  beginCoinpayLink,
  COINPAY_STATE_COOKIE,
  coinpayStateCookieOptions,
  readCoinpayLink,
  sameCoinpayState,
} from '../lib/coinpay.js';
import { coinpayFetch } from '../lib/coinpay-ua.js';
import { acceptInvite, attributeReferral, looksLikeInvite } from '../lib/credits.js';
import { callerAddress } from '../lib/gate.js';
import { render, requireUser, respond } from '../lib/http.js';
import { sendLoginLink } from '../lib/mail.js';
import { profiles } from '../lib/profile.js';
import { SignIn } from '../views/account.jsx';

const PK_COOKIE = 'r4k_pk';
/** Set by /i/<code>; also carried on the emailed link (login_tokens.invite_code). */
export const INVITE_COOKIE = 'r4k_invite';
/** @profullstack/affiliates' REF_COOKIE: set from ?ref= on any page. */
export const REF_COOKIE = 'referral_code';
const inviteFrom = (c) => {
  const v = getCookie(c, INVITE_COOKIE);
  return v && looksLikeInvite(v) ? v : null;
};
const clearCookie = (c, name) => setCookie(c, name, '', { path: '/', maxAge: 0 });

/** The address an account made by CoinPay sign-in carries: `.invalid` can never receive mail. */
export const coinpayPlaceholderEmail = (sub) =>
  `coinpay-${String(sub)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .slice(0, 60)}@coinpay.invalid`;

export function registerAuth(app) {
  app.get('/login', async (c) => {
    if (c.get('user')) return c.redirect(c.req.query('next') ?? '/settings', 303);
    return c.html(
      await render(<SignIn mode="login" next={c.req.query('next')} error={c.req.query('error')} />),
    );
  });
  app.get('/signup', async (c) => {
    if (c.get('user')) return c.redirect('/settings', 303);
    return c.html(
      await render(<SignIn mode="signup" next={c.req.query('next')} invite={inviteFrom(c)} />),
    );
  });

  app.get('/auth/coinpay/connect', (c) => {
    const user = requireUser(c);
    if (!config.coinpayOAuth.clientId || !config.coinpayOAuth.clientSecret)
      return c.redirect('/settings?error=coinpay_unconfigured', 303);
    const { url, cookie } = beginCoinpayLink(user.id);
    setCookie(c, COINPAY_STATE_COOKIE, cookie, coinpayStateCookieOptions());
    return c.redirect(url, 302);
  });

  /** Sign in (or sign up) with CoinPay: no account needed first. */
  app.get('/auth/coinpay/login', (c) => {
    const next = c.req.query('next') ?? '/gpus';
    if (c.get('user')) return c.redirect(next.startsWith('/') ? next : '/gpus', 303);
    if (!config.coinpayOAuth.clientId || !config.coinpayOAuth.clientSecret)
      return c.redirect('/login?error=CoinPay%20sign-in%20is%20not%20configured', 303);
    const { url, cookie } = beginCoinpayLink(null, { next });
    setCookie(c, COINPAY_STATE_COOKIE, cookie, coinpayStateCookieOptions());
    return c.redirect(url, 302);
  });

  app.get('/auth/coinpay/callback', async (c) => {
    const user = c.get('user');
    const pending = readCoinpayLink(getCookie(c, COINPAY_STATE_COOKIE));
    setCookie(c, COINPAY_STATE_COOKIE, '', {
      ...coinpayStateCookieOptions(0),
      path: '/auth/coinpay',
    });
    const signin = Boolean(pending) && pending.userId === '';
    const fail = (reason) =>
      signin
        ? c.redirect(
            `/login?error=${encodeURIComponent(`CoinPay sign-in failed (${reason})`)}`,
            303,
          )
        : c.redirect(`/settings?error=coinpay_${reason}`, 303);
    if (!pending || !sameCoinpayState(pending.state, c.req.query('state'))) return fail('state');
    if (!signin && (!user || pending.userId !== String(user.id))) return fail('state');
    if (c.req.query('error')) return fail('denied');
    const code = c.req.query('code');
    if (!code) return fail('failed');

    let who;
    try {
      const result = await finishSignIn({
        code,
        verifier: pending.verifier,
        nonce: pending.nonce,
        clientId: config.coinpayOAuth.clientId,
        clientSecret: config.coinpayOAuth.clientSecret,
        redirectUri: config.coinpayOAuth.redirectUri,
        fetch: coinpayFetch,
      });
      who = {
        sub: result.sub,
        email: typeof result.email === 'string' ? result.email : null,
        name: typeof result.name === 'string' ? result.name : null,
        openprofileUrl: safeOpenProfileUrl(result.userinfo.openprofile_url),
      };
    } catch (error) {
      console.error('[auth] CoinPay link failed:', error instanceof Error ? error.message : error);
      return fail('failed');
    }

    if (signin) {
      /*
       * Bind by `sub` only. CoinPay's email is unverified (email_verified is
       * always false), so it never finds, merges or creates an account by
       * address: a new CoinPay user gets an account of its own, under a
       * placeholder address that can never receive mail.
       */
      try {
        const bySub = await accounts.coinpayIdentityBySub(who.sub);
        let userId = bySub?.user_id ?? null;
        if (!userId) {
          const created = await accounts.findOrCreateUser(coinpayPlaceholderEmail(who.sub));
          const linked = await accounts.linkCoinpayIdentity({
            userId: created.id,
            sub: who.sub,
            email: who.email,
            name: who.name,
            openprofileUrl: who.openprofileUrl,
          });
          if (!linked) return fail('already_linked');
          userId = created.id;
        }
        const sessionId = await accounts.startSession({
          userId,
          ttlDays: config.session.ttlDays,
          userAgent: c.req.header('user-agent') ?? null,
        });
        c.header('set-cookie', auth.sessionCookie(sessionId));
        return c.redirect(pending.next ?? '/gpus', 303);
      } catch (error) {
        console.error(
          '[auth] CoinPay sign-in failed:',
          error instanceof Error ? error.message : error,
        );
        return fail('failed');
      }
    }

    const bySub = await accounts.coinpayIdentityBySub(who.sub);
    if (bySub && String(bySub.user_id) !== String(user.id)) return fail('already_linked');
    const byUser = await accounts.coinpayIdentityForUser(user.id);
    if (byUser && byUser.sub !== who.sub) return fail('other_account');
    let linked;
    try {
      linked = await accounts.linkCoinpayIdentity({
        userId: user.id,
        sub: who.sub,
        email: who.email,
        name: who.name,
        openprofileUrl: who.openprofileUrl,
      });
    } catch (error) {
      console.error(
        '[auth] CoinPay identity save failed:',
        error instanceof Error ? error.message : error,
      );
      return fail('already_linked');
    }
    if (!linked) return fail('already_linked');
    if (who.openprofileUrl) {
      try {
        await saveOpenProfileContact(profiles, String(user.id), who.openprofileUrl);
      } catch (error) {
        console.warn(
          '[auth] OpenProfile import skipped:',
          error instanceof Error ? error.message : error,
        );
      }
    }
    return c.redirect('/settings?notice=CoinPay%20connected', 303);
  });

  app.post('/auth/coinpay/disconnect', async (c) => {
    const user = requireUser(c);
    await accounts.unlinkCoinpayIdentity(user.id);
    return c.redirect('/settings?notice=CoinPay%20disconnected', 303);
  });

  /** Request a link. The answer is identical whether or not the address exists. */
  app.post('/api/auth/magic', async (c) => {
    const body = await c.req.parseBody();
    const json = (c.req.header('accept') ?? '').includes('application/json');

    /*
     * The signup form carries the shared profile fields; plain sign-in does not and
     * is never asked for them. They are checked here, before any link exists, and
     * a refusal goes back to the form with what was typed. The same answer for a
     * known or unknown address, so it says nothing about who has an account.
     */
    let profile = null;
    if (body.mode === 'signup') {
      const check = validateProfile(body);
      if (!check.ok) {
        if (json) return c.json({ error: 'Some fields need fixing.', errors: check.errors }, 400);
        return c.html(
          await render(
            <SignIn
              mode="signup"
              next={body.next}
              values={body}
              errors={check.errors}
              invite={looksLikeInvite(body.invite) ? String(body.invite) : inviteFrom(c)}
            />,
          ),
          400,
        );
      }
      profile = check.profile;
    }

    const email = String(body.email ?? '')
      .trim()
      .toLowerCase();
    const next = String(body.next ?? '/settings');
    const invite = looksLikeInvite(body.invite) ? String(body.invite) : inviteFrom(c);
    if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      try {
        const url = await auth.createLoginLink(email, { next, profile, invite });
        await sendLoginLink({ email, url });
      } catch (err) {
        console.error('[auth] link send failed:', err.message);
        if (!config.mail.enabled)
          console.log(
            `[auth] mail is not configured; the link would have been ${await auth.createLoginLink(email, { next, profile, invite })}`,
          );
      }
    }
    if (json) return c.json({ ok: true });
    return c.html(await render(<SignIn mode="login" sent />));
  });

  app.get('/auth/magic', async (c) => {
    const token = c.req.query('t');
    if (!token) return c.redirect('/login', 303);
    const result = await auth.consumeLoginLink(token, { userAgent: c.req.header('user-agent') });
    if (!result)
      return c.html(
        await render(
          <SignIn
            mode="login"
            error="That link has expired or was already used. Ask for another."
          />,
        ),
        400,
      );
    // The fields typed on the signup form, saved now that the account exists and
    // the link has proved the mailbox. A failure here never costs anybody their
    // sign-in: settings asks again.
    if (result.profile) {
      await saveSignupProfile(profiles, result.user.id, result.profile, {
        email: result.user.email,
      }).catch((err) => console.error('[auth] signup profile save failed:', err.message));
    }
    if (result.user?.created) {
      // An affiliate link (?ref=) seen before sign-up: first touch, new accounts only.
      const ref = getCookie(c, REF_COOKIE);
      if (ref)
        await attributeReferral({ userId: result.user.id, code: ref }).catch((err) =>
          console.error('[auth] attribution failed:', err.message),
        );
      // An invite counts only for an account this link just created: spending
      // the link proved the mailbox. The code comes from the link itself first,
      // so a link opened in another browser still counts.
      const invite = result.invite ?? inviteFrom(c);
      if (invite)
        await acceptInvite({ user: result.user, code: invite, ip: callerAddress(c) }).catch((err) =>
          console.error('[auth] invite accept failed:', err.message),
        );
    }
    if (getCookie(c, REF_COOKIE)) clearCookie(c, REF_COOKIE);
    if (getCookie(c, INVITE_COOKIE)) clearCookie(c, INVITE_COOKIE);
    c.header('set-cookie', auth.sessionCookie(result.sessionId), { append: true });
    const next = c.req.query('next');
    return c.redirect(next?.startsWith('/') ? next : '/settings', 303);
  });

  app.post('/api/auth/logout', async (c) => {
    const sid = getCookie(c, config.session.cookie);
    if (sid) await accounts.endSession(sid);
    c.header('set-cookie', auth.sessionCookie('', { clear: true }));
    return respond(c, { redirectTo: '/' });
  });

  const stash = async (c, challenge) => {
    const id = await accounts.stashChallenge(challenge);
    setCookie(c, PK_COOKIE, id, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 300,
      secure: config.isProd,
    });
  };
  const take = async (c) => {
    const id = getCookie(c, PK_COOKIE);
    return id ? accounts.takeChallenge(id) : null;
  };

  app.post('/api/auth/passkey/register/options', async (c) => {
    const user = requireUser(c);
    const options = await auth.passkeyRegistrationOptions(user);
    await stash(c, options.challenge);
    return c.json(options);
  });
  app.post('/api/auth/passkey/register/verify', async (c) => {
    const user = requireUser(c);
    const expectedChallenge = await take(c);
    if (!expectedChallenge) return c.json({ error: 'challenge expired' }, 400);
    const ok = await auth.verifyPasskeyRegistration({
      user,
      response: await c.req.json(),
      expectedChallenge,
    });
    return c.json({ ok }, ok ? 200 : 400);
  });
  app.post('/api/auth/passkey/remove', async (c) => {
    const user = requireUser(c);
    const body = await c.req.parseBody();
    await accounts.deletePasskey({
      userId: user.id,
      credentialId: String(body.credential_id ?? ''),
    });
    return respond(c, { redirectTo: '/settings', notice: 'Passkey removed.' });
  });
  app.post('/api/auth/passkey/authenticate/options', async (c) => {
    const options = await auth.passkeyAuthenticationOptions();
    await stash(c, options.challenge);
    return c.json(options);
  });
  app.post('/api/auth/passkey/authenticate/verify', async (c) => {
    const expectedChallenge = await take(c);
    if (!expectedChallenge) return c.json({ error: 'challenge expired' }, 400);
    const result = await auth.verifyPasskeyAuthentication({
      response: await c.req.json(),
      expectedChallenge,
      userAgent: c.req.header('user-agent'),
    });
    if (!result) return c.json({ error: 'That passkey was not recognised.' }, 400);
    c.header('set-cookie', auth.sessionCookie(result.sessionId));
    return c.json({ ok: true });
  });
}

function safeOpenProfileUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}
