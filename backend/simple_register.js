require('dotenv').config();
const Srf = require('drachtio-srf');
const srf = new Srf();

let localHost = null;
let registrationTimeout = null;

// Connect to drachtio-server
srf.connect({
  host: process.env.DRACHTIO_HOST || 'localhost',
  port: process.env.DRACHTIO_PORT || 9022,
  secret: process.env.DRACHTIO_SECRET || 'cymru'
});

srf.on('connect', (err, hostport) => {
  if (err) {
    console.error('Error connecting to drachtio:', err);
    return;
  }
  
  console.log(`Connected to drachtio server at ${hostport}`);
  localHost = hostport.split(':')[0];
  registerWithProvider();
});

function registerWithProvider() {
  const registerUri = `sip:${process.env.SIP_HOST}:${process.env.SIP_PORT};transport=udp`;
  
  srf.request(registerUri, {
    method: 'REGISTER',
    headers: {
      'From': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
      'To': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
      'Contact': `<sip:${process.env.SIP_USERNAME}@${localHost}:5060;transport=udp>`,
      'Expires': 3600
    },
    auth: {
      username: process.env.SIP_USERNAME,
      password: process.env.SIP_PASSWORD
    }
  }, (err, req) => {
    if (err) {
      console.error('Registration failed:', err);
      registrationTimeout = setTimeout(registerWithProvider, 60000);
    } else {
      req.on('response', (res) => {
        if (res.status === 200) {
            console.log(res);
            
          console.log('Successfully registered with SIP provider');
          const expires = parseInt(res.get('Expires') || 3600);
          registrationTimeout = setTimeout(registerWithProvider, expires * 800);
        }
      });
    }
  });
}

function unregisterFromProvider() {
  // Clear any pending re-registration
  if (registrationTimeout) {
    clearTimeout(registrationTimeout);
    registrationTimeout = null;
  }
  
  if (!localHost) {
    console.log('Not registered, skipping unregistration');
    return Promise.resolve();
  }
  
  return new Promise((resolve, reject) => {
    const registerUri = `sip:${process.env.SIP_HOST}:${process.env.SIP_PORT};transport=udp`;
    
    srf.request(registerUri, {
      method: 'REGISTER',
      headers: {
        'From': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
        'To': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
        'Contact': `<sip:${process.env.SIP_USERNAME}@${localHost}:5060;transport=udp>`,
        'Expires': 0
      },
      auth: {
        username: process.env.SIP_USERNAME,
        password: process.env.SIP_PASSWORD
      }
    }, (err, req) => {
      if (err) {
        console.error('Unregistration failed:', err);
        reject(err);
      } else {
        req.on('response', (res) => {
          if (res.status === 200) {
            console.log('Successfully unregistered from SIP provider');
            resolve();
          } else {
            console.error('Unregistration failed with status:', res.status);
            reject(new Error(`Unregistration failed: ${res.status}`));
          }
        });
      }
    });
  });
}

// Graceful shutdown handling
async function gracefulShutdown(signal) {
  console.log(`\n${signal} received, shutting down gracefully...`);
  
  try {
    await unregisterFromProvider();
    srf.disconnect();
    console.log('Shutdown complete');
    process.exit(0);
  } catch (err) {
    console.error('Error during shutdown:', err);
    process.exit(1);
  }
}

// Handle shutdown signals
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

srf.on('error', (err) => {
  console.error('Drachtio error:', err);
});