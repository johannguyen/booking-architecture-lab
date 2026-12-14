export const demoCheckoutRoles = ['intents:create', 'intents:read', 'intents:refund', 'intents:payout'];

export function demoUsers(realm, password) {
  const banking = realm === 'banking-lab';
  if (!banking && realm !== 'architecture-labs') throw new Error('Unsupported demo realm');
  const users = [];
  for (const [prefix, bankId, bookingId, firstName] of [
    ['user', '31', '41', 'Demo guest'],
    ['host', '32', '42', 'Demo host'],
  ]) {
    for (let index = 1; index <= 3; index++) {
      const username = prefix + index;
      users.push({
        id: (banking ? bankId : bookingId) + '000000-0000-4000-8000-00000000000' + index,
        username,
        enabled: true,
        firstName,
        lastName: String(index),
        email: username + '@example.invalid',
        emailVerified: true,
        requiredActions: [],
        credentials: [{ type: 'password', value: password, temporary: false }],
        clientRoles: banking
          ? { 'bank-api': ['customer'] }
          : { 'booking-api': prefix === 'host' ? ['customer', 'host'] : ['customer'] },
      });
    }
  }
  if (banking) {
    users.push({
      id: '33000000-0000-4000-8000-000000000001',
      username: 'bookingapp',
      enabled: true,
      firstName: 'Booking',
      lastName: 'Platform',
      email: 'bookingapp@example.invalid',
      emailVerified: true,
      requiredActions: [],
      credentials: [{ type: 'password', value: password, temporary: false }],
      clientRoles: { 'bank-api': ['customer'] },
    });
  }
  return users;
}
