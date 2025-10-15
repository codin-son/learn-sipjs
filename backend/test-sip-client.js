const SIP = require('sip.js');

// Configure the SIP client
const userAgent = new SIP.UA({
  uri: 'sip:dhorton@sip.drachtio.org',
  transportOptions: {
    server: 'ws://127.0.0.1:5060' // Adjust to UDP or TCP if needed
  }
});

// Handle UA events
userAgent.on('registered', () => {
  console.log('SIP client registered');
});

userAgent.on('registrationFailed', (err) => {
  console.error('Registration failed:', err);
});

userAgent.on('invite', (session) => {
  console.log('Received INVITE response');
  session.on('rejected', (response, cause) => {
    console.log('Call rejected:', response, cause);
    console.log('Headers:', response.headers);
  });
});

// Start the UA
userAgent.start();

// Place a call
const target = 'sip:22@sip.drachtio.org';
const session = userAgent.invite(target, {
  sessionDescriptionHandlerOptions: {
    constraints: { audio: true, video: false }
  }
});

session.on('rejected', (response, cause) => {
  console.log('INVITE rejected with:', response.status_code, cause);
  console.log('Response headers:', response.headers);
  process.exit();
});

session.on('accepted', () => {
  console.log('Call accepted (unexpected for this test)');
  process.exit();
});