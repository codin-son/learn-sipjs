require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const Srf = require('drachtio-srf');
const srf = new Srf();

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

let localHost = null;
let registrationTimeout = null;
let isRegistered = false;
const activeClients = new Map();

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
        }
      });
    }
  });
}

// WebSocket connection handling
wss.on('connection', (ws) => {
  const clientId = Math.random().toString(36).substr(2, 9);
  console.log(`Client connected: ${clientId}`);
  
  activeClients.set(clientId, { 
    ws, 
    dialog: null,
    callStartTime: null,
    autoHangupTimer: null
  });

  ws.on('message', async (message) => {
    try {
      const data = JSON.parse(message);
      console.log(`Received from ${clientId}:`, data.type);

      switch (data.type) {
        case 'call':
          await handleCall(clientId, data.phoneNumber);
          break;
        case 'hangup':
          await handleHangup(clientId);
          break;
        case 'answer':
          await handleAnswer(clientId);
          break;
        default:
          console.log('Unknown message type:', data.type);
      }
    } catch (err) {
      console.error('Error processing message:', err);
      ws.send(JSON.stringify({ type: 'error', message: err.message }));
    }
  });

  ws.on('close', () => {
    console.log(`Client disconnected: ${clientId}`);
    handleHangup(clientId);
    activeClients.delete(clientId);
  });

  ws.send(JSON.stringify({ 
    type: 'connected', 
    clientId,
    registered: isRegistered 
  }));
});

async function handleCall(clientId, phoneNumber) {
  const client = activeClients.get(clientId);
  if (!client) return;

  if (!isRegistered) {
    client.ws.send(JSON.stringify({ 
      type: 'error', 
      message: 'Not registered with SIP provider' 
    }));
    return;
  }

  console.log(`Making call to ${phoneNumber} for client ${clientId}`);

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
        if (req) {
          console.log(`📤 INVITE sent for ${clientId}`);
        }
      },
      cbProvisional: (res) => {
        console.log(`📞 Provisional: ${res.status} ${res.reason} for ${clientId}`);
        
        if (res.status === 180 || res.status === 183) {
          client.ws.send(JSON.stringify({ type: 'ringing' }));
        }
      }
    },
    (err, dialog) => {
      if (err) {
        // Handle explicit SIP rejection codes
        const status = err.status;
        const reason = err.reason || '';
        
        callRejected = true;
        console.log(`❌ Call failed: ${status} ${reason}`);
        
        let rejectionType = 'call-failed';
        let message = `${status} ${reason}`;
        
        switch(status) {
          case 486:
            rejectionType = 'call-rejected';
            message = 'User is busy';
            break;
          case 603:
            rejectionType = 'call-rejected';
            message = 'User declined the call';
            break;
          case 487:
            rejectionType = 'call-cancelled';
            message = 'Request terminated';
            break;
          case 480:
            rejectionType = 'call-failed';
            message = 'User temporarily unavailable';
            break;
          case 404:
            rejectionType = 'call-failed';
            message = 'User not found';
            break;
          case 408:
            rejectionType = 'call-timeout';
            message = 'Request timeout (no answer)';
            break;
          case 484:
            rejectionType = 'call-failed';
            message = 'Invalid phone number';
            break;
          case 488:
            rejectionType = 'call-failed';
            message = 'Media not acceptable';
            break;
        }
        
        client.ws.send(JSON.stringify({ 
          type: rejectionType,
          status: status,
          message: message
        }));
        
        return;
      }

      // Call was "answered" (200 OK received)
      client.callStartTime = Date.now();
      client.dialog = dialog;
      
      console.log(`✅ Call connected for ${clientId}`);
      client.ws.send(JSON.stringify({ type: 'answered' }));

      // Monitor for early termination (rejection detection)
      dialog.on('destroy', (msg) => {
        if (callRejected) return;
        
        // Clear auto-hangup timer if exists
        if (client.autoHangupTimer) {
          clearTimeout(client.autoHangupTimer);
          client.autoHangupTimer = null;
        }

        const duration = (Date.now() - client.callStartTime) / 1000;
        
        // Determine if remote party initiated the BYE
        const remoteBye = msg && msg.source === 'network';
        
        console.log(`Call ended for ${clientId}: duration=${duration.toFixed(1)}s, remoteBye=${remoteBye}`);
        
        // Detect rejection based on early hangup
        if (duration < 3) {
          console.log(`🚫 Call REJECTED by user for ${clientId} (early hangup after ${duration.toFixed(1)}s)`);
          client.ws.send(JSON.stringify({ 
            type: 'call-rejected',
            message: 'User rejected the call',
            duration: duration.toFixed(1)
          }));
        } else if (duration < 5 && remoteBye) {
          console.log(`⚠️ Call ended quickly for ${clientId} (${duration.toFixed(1)}s) - possible rejection`);
          client.ws.send(JSON.stringify({ 
            type: 'call-ended-early',
            message: 'Call ended quickly (possible rejection)',
            duration: duration.toFixed(1)
          }));
        } else if (remoteBye) {
          console.log(`📞 Remote party hung up for ${clientId} (${duration.toFixed(1)}s)`);
          client.ws.send(JSON.stringify({ 
            type: 'remote-hangup',
            message: 'Remote party ended the call',
            duration: duration.toFixed(1)
          }));
        } else {
          console.log(`🛑 Call ended locally for ${clientId} (${duration.toFixed(1)}s)`);
          client.ws.send(JSON.stringify({ 
            type: 'hangup',
            message: 'Call ended',
            duration: duration.toFixed(1)
          }));
        }
        
        client.dialog = null;
        client.callStartTime = null;
      });

      // Auto-hangup after 30 seconds (configurable)
      client.autoHangupTimer = setTimeout(() => {
        if (dialog && !dialog.destroyed) {
          console.log(`⏱️ Auto-hangup timer expired for ${clientId}`);
          dialog.destroy();
        }
      }, 30000);
    }
  );
}

async function handleHangup(clientId) {
  const client = activeClients.get(clientId);
  if (!client) return;

  if (client.autoHangupTimer) {
    clearTimeout(client.autoHangupTimer);
    client.autoHangupTimer = null;
  }

  if (client.dialog && !client.dialog.destroyed) {
    console.log(`Hanging up call for client ${clientId}`);
    client.dialog.destroy();
    client.dialog = null;
    client.callStartTime = null;
  }
}

async function handleAnswer(clientId) {
  const client = activeClients.get(clientId);
  if (!client) return;
  
  // For now, just acknowledge
  client.ws.send(JSON.stringify({ type: 'answer-ack' }));
}

// REST API endpoints for testing
app.get('/status', (req, res) => {
  res.json({
    registered: isRegistered,
    activeClients: activeClients.size,
    drachtioConnected: srf.idle
  });
});

app.post('/call', async (req, res) => {
  const { phoneNumber, clientId } = req.body;
  
  if (!phoneNumber) {
    return res.status(400).json({ error: 'Phone number required' });
  }

  // If clientId provided, use that client, otherwise use first available
  const targetClientId = clientId || Array.from(activeClients.keys())[0];
  
  if (!targetClientId) {
    return res.status(400).json({ error: 'No clients connected' });
  }

  await handleCall(targetClientId, phoneNumber);
  res.json({ success: true, clientId: targetClientId });
});

// Graceful shutdown
async function gracefulShutdown(signal) {
  console.log(`\n${signal} received, shutting down gracefully...`);
  
  try {
    if (registrationTimeout) {
      clearTimeout(registrationTimeout);
    }
    
    // Clean up all active calls
    activeClients.forEach((client, clientId) => {
      if (client.autoHangupTimer) {
        clearTimeout(client.autoHangupTimer);
      }
      if (client.dialog && !client.dialog.destroyed) {
        client.dialog.destroy();
      }
    });
    
    // Close all WebSocket connections
    wss.clients.forEach(client => {
      client.close();
    });
    
    srf.disconnect();
    server.close();
    console.log('Shutdown complete');
    process.exit(0);
  } catch (err) {
    console.error('Error during shutdown:', err);
    process.exit(1);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

srf.on('error', (err) => {
  console.error('Drachtio error:', err);
});

const PORT = process.env.WS_PORT || 3001;
server.listen(PORT, () => {
  console.log(`WebSocket server running on port ${PORT}`);
});