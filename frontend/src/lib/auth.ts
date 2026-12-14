import Keycloak, { type KeycloakConfig } from 'keycloak-js';

export type Identity = { username: string; operator: boolean };
let keycloak: Keycloak | undefined;
let startup: Promise<Identity | null> | undefined;
let onLogout: (() => void) | undefined;

async function config(): Promise<KeycloakConfig> {
  const local: KeycloakConfig = { url: 'http://localhost:8190', realm: 'architecture-labs', clientId: 'booking-web' };
  const response = await fetch('/auth-config.json', { cache: 'no-store', signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
  if (!response?.ok || !response.headers.get('content-type')?.includes('application/json')) return local;
  const data = await response.json() as { url?: unknown; realm?: unknown; clientId?: unknown } | null;
  if (!data || typeof data.url !== 'string' || typeof data.realm !== 'string' || typeof data.clientId !== 'string') {
    throw new Error('The sign-in configuration is invalid.');
  }
  const url = new URL(data.url);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('The sign-in URL is invalid.');
  return { url: url.href.replace(/\/$/, ''), realm: data.realm, clientId: data.clientId };
}

export function startAuth(notifyLogout: () => void): Promise<Identity | null> {
  onLogout = notifyLogout;
  startup ??= config().then(async options => {
    keycloak = new Keycloak(options);
    keycloak.onAuthLogout = () => onLogout?.();
    const authenticated = await keycloak.init({
      onLoad: 'check-sso', pkceMethod: 'S256', flow: 'standard', checkLoginIframe: false,
      redirectUri: window.location.origin + '/',
    });
    if (!authenticated) return null;
    return {
      username: keycloak.tokenParsed?.preferred_username ?? keycloak.tokenParsed?.sub ?? 'Signed in',
      operator: keycloak.hasResourceRole('operator', 'booking-api'),
    };
  });
  return startup;
}

export async function signIn() {
  if (!keycloak) throw new Error('The sign-in service is not ready.');
  await keycloak.login({ redirectUri: window.location.origin + '/' });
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
