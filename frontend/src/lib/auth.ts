import Keycloak, { type KeycloakConfig } from 'keycloak-js';
import { paymentSettings, type PaymentSettings } from './payments';

export type Identity = { username: string; operator: boolean };
let keycloak: Keycloak | undefined;
type AuthState = { identity: Identity | null; payments: PaymentSettings };
let startup: Promise<AuthState> | undefined;
let onLogout: (() => void) | undefined;

export function onPaymentReturn() { return window.location.pathname === '/payment-return'; }
function returnUri() { return window.location.origin + (onPaymentReturn() ? '/payment-return' : '/'); }

async function config(): Promise<{ oidc: KeycloakConfig; payments: PaymentSettings }> {
  const local: KeycloakConfig = { url: 'http://localhost:8190', realm: 'architecture-labs', clientId: 'booking-web' };
  const response = await fetch('/auth-config.json', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
  if (!response?.ok || !response.headers.get('content-type')?.includes('application/json')) return { oidc: local, payments: paymentSettings('hosted', undefined, false) };
  const data = await response.json() as { url?: unknown; realm?: unknown; clientId?: unknown; paymentMode?: unknown; bankApprovalOrigin?: unknown; paymentsConfigured?: unknown } | null;
  if (!data || typeof data.url !== 'string' || typeof data.realm !== 'string' || typeof data.clientId !== 'string') {
    throw new Error('The sign-in configuration is invalid.');
  }
  const url = new URL(data.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('The sign-in URL is invalid.');
  return {
    oidc: { url: url.href.replace(/\/$/, ''), realm: data.realm, clientId: data.clientId },
    payments: paymentSettings(data.paymentMode, data.bankApprovalOrigin, data.paymentsConfigured),
  };
}

export function startAuth(notifyLogout: () => void): Promise<AuthState> {
  onLogout = notifyLogout;
  startup ??= config().then(async ({ oidc, payments }) => {
    keycloak = new Keycloak(oidc);
    keycloak.onAuthLogout = () => onLogout?.();
    const authenticated = await keycloak.init({
      onLoad: 'check-sso', pkceMethod: 'S256', flow: 'standard', checkLoginIframe: false,
      redirectUri: returnUri(),
    });
    if (!authenticated) return { identity: null, payments };
    return {
      payments,
      identity: { username: keycloak.tokenParsed?.preferred_username ?? keycloak.tokenParsed?.sub ?? 'Signed in',
      operator: keycloak.hasResourceRole('operator', 'booking-api') },
    };
  });
  return startup;
}

export async function signIn() {
  if (!keycloak) throw new Error('The sign-in service is not ready.');
  await keycloak.login({ redirectUri: returnUri() });
}

export async function signOut() {
  if (!keycloak) return;
  await keycloak.logout({ redirectUri: window.location.origin + '/' });
}

export async function accessToken(): Promise<string> {
  if (!keycloak?.authenticated || !keycloak.token) throw new Error('Sign in before using the booking service.');
  try {
    await keycloak.updateToken(30);
  } catch (error) {
    // When the refresh token has expired or been revoked the SDK clears it and
    // calls onAuthLogout. A temporary outage does not persist any credentials.
    if (!keycloak.authenticated) onLogout?.();
    throw new Error('Could not refresh your sign-in. Please try again.', { cause: error });
  }
  if (!keycloak.token) throw new Error('Your sign-in expired. Sign in again.');
  return keycloak.token;
}
