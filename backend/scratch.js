require('dotenv').config();
const Srf = require('drachtio-srf');
const srf = new Srf();

let localHost = null;
let registrationTimeout = null;
let isRegistered = false;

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
          console.log('Successfully registered with SIP provider');
          isRegistered = true;
          const expires = parseInt(res.get('Expires') || 3600);
          registrationTimeout = setTimeout(registerWithProvider, expires * 800);
          
          // Make test call after successful registration
          setTimeout(() => makeTestCall('+60143749941'), 2000);
        }
      });
    }
  });
}

function makeTestCall(phoneNumber) {
  if (!isRegistered) {
    console.error('Cannot make call: Not registered');
    return;
  }

  console.log(`Making test call to ${phoneNumber}...`);

  const sdp = `v=0
o=- 3810463268 3810463268 IN IP4 ${localHost}
s=drachtio
c=IN IP4 ${localHost}
t=0 0
m=audio 10000 RTP/AVP 0 8 101
a=rtpmap:0 PCMU/8000
a=rtpmap:8 PCMA/8000
a=rtpmap:101 telephone-event/8000
a=fmtp:101 0-16
a=ptime:20
a=sendrecv`;

  const inviteUri = `sip:${phoneNumber}@${process.env.SIP_HOST}:${process.env.SIP_PORT};transport=udp`;

  let inviteReq;
  let callStartTime;
  let callRejected = false;

  srf.createUAC(inviteUri,
    {
      localSdp: sdp,
      headers: {
        'From': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
        'To': `<sip:${phoneNumber}@${process.env.SIP_HOST}>`,
        'Contact': `<sip:${process.env.SIP_USERNAME}@${localHost}:5060;transport=udp>`
      },
      auth: {
        username: process.env.SIP_USERNAME,
        password: process.env.SIP_PASSWORD
      }
    },
    {
      cbRequest: (req) => {
        inviteReq = req;
        if (req) {
          console.log('📤 INVITE sent');
        }
      },
      cbProvisional: (res) => {
        console.log(`📞 Provisional response: ${res.status} ${res.reason}`);
        
        // Some providers send specific provisional codes
        if (res.status === 199) {
          console.log('🔔 Early dialog notification');
        }
      }
    },
    (err, dialog) => {
      if (err) {
        // Check specific rejection codes
        const status = err.status;
        const reason = err.reason || '';
        
        callRejected = true;
        
        switch(status) {
          case 486:
            console.log('🚫 Call REJECTED: User is busy');
            break;
          case 603:
            console.log('🚫 Call REJECTED: User declined the call');
            break;
          case 487:
            console.log('🚫 Call CANCELLED: Request terminated');
            break;
          case 480:
            console.log('📵 Call FAILED: User temporarily unavailable');
            break;
          case 404:
            console.log('❌ Call FAILED: User not found');
            break;
          case 408:
            console.log('⏱️ Call FAILED: Request timeout (no answer)');
            break;
          case 484:
            console.log('❌ Call FAILED: Invalid phone number/address');
            break;
          case 488:
            console.log('❌ Call FAILED: Not acceptable (codec/media issue)');
            break;
          default:
            console.error(`❌ Call FAILED: ${status} ${reason}`);
        }
        
        return;
      }

      // Call was "answered" - but might be auto-answered by carrier
      callStartTime = Date.now();
      console.log('✅ Call connected (200 OK received)');
      
      let autoHangupTimer = null;
      let callEnded = false;

      // Monitor for early hangup (likely rejection)
      dialog.on('destroy', () => {
        if (callEnded) return;
        callEnded = true;
        
        if (autoHangupTimer) {
          clearTimeout(autoHangupTimer);
        }

        const duration = (Date.now() - callStartTime) / 1000;
        
        // Carriers often auto-answer and play rejection tone for 1-3 seconds
        if (duration < 3) {
          console.log(`🚫 Call REJECTED by user (early hangup after ${duration.toFixed(1)}s)`);
        } else if (duration < 5) {
          console.log(`⚠️ Call ended quickly (${duration.toFixed(1)}s) - possible rejection`);
        } else {
          console.log(`🛑 Call ended normally (duration: ${duration.toFixed(1)}s)`);
        }
      });

      // Listen for BYE from remote party (user hanging up)
      dialog.on('info', (req, res) => {
        console.log('ℹ️ INFO received:', req.body);
        res.send(200);
      });

      // Optional: auto-hangup after 15 seconds for testing
      autoHangupTimer = setTimeout(() => {
        if (dialog && !dialog.destroyed) {
          callEnded = true;
          console.log('👋 Auto-hangup (timer expired)');
          dialog.destroy();
        }
      }, 15000);
    }
  );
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