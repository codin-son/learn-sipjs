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
  
  activeClients.set(clientId, { ws, dialog: null });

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

  try {
    srf.request(inviteUri, {
      method: 'INVITE',
      headers: {
        'From': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
        'To': `<sip:${phoneNumber}@${process.env.SIP_HOST}>`,
        'Contact': `<sip:${process.env.SIP_USERNAME}@${localHost}:5060;transport=udp>`,
        'Content-Type': 'application/sdp'
      },
      body: sdp,
      auth: {
        username: process.env.SIP_USERNAME,
        password: process.env.SIP_PASSWORD
      }
    }, (err, req) => {
      if (err) {
        console.error('Call failed:', err);
        client.ws.send(JSON.stringify({ type: 'call-failed', message: err.message }));
        return;
      }

      req.on('response', (res) => {
        console.log(`Call response: ${res.status} ${res.reason}`);

        if (res.status === 180 || res.status === 183) {
          client.ws.send(JSON.stringify({ type: 'ringing' }));
        } else if (res.status === 200) {
          // Log the Contact header for debugging
          const contactHeader = res.get('Contact');
          console.log('Contact header:', contactHeader);

          // Parse the Contact header to extract the SIP URI
          let ackUri = contactHeader;
          // Remove < and > if present
          if (ackUri.startsWith('<') && ackUri.endsWith('>')) {
            ackUri = ackUri.slice(1, -1);
          }
          // Remove any parameters (e.g., ;transport=udp)
          ackUri = ackUri.split(';')[0];
          // Ensure the URI starts with sip: or sips:
          if (!ackUri.startsWith('sip:') && !ackUri.startsWith('sips:')) {
            console.error('Invalid Contact URI:', ackUri);
            client.ws.send(JSON.stringify({ type: 'error', message: 'Invalid Contact URI in response' }));
            return;
          }

          // Send ACK request
          srf.request({
            method: 'ACK',
            headers: {
              'From': `<sip:${process.env.SIP_USERNAME}@${process.env.SIP_HOST}>`,
              'To': res.get('To'),
              'CSeq': res.get('CSeq').replace('INVITE', 'ACK'),
              'Call-ID': res.get('Call-ID'),
              'Via': res.get('Via'),
              'Contact': `<sip:${process.env.SIP_USERNAME}@${localHost}:5060;transport=udp>`
            },
            uri: ackUri
          }, (err) => {
            if (err) {
              console.error('Failed to send ACK:', err);
              client.ws.send(JSON.stringify({ type: 'error', message: 'Failed to send ACK: ' + err.message }));
              return;
            }
            // Store the dialog
            client.dialog = req;
            client.ws.send(JSON.stringify({ type: 'answered' }));
          });
        } else if (res.status >= 400) {
          client.ws.send(JSON.stringify({ 
            type: 'call-failed', 
            message: `${res.status} ${res.reason}` 
          }));
        }
      });
    });
  } catch (err) {
    console.error('Error making call:', err);
    client.ws.send(JSON.stringify({ type: 'error', message: err.message }));
  }
}

async function handleHangup(clientId) {
  const client = activeClients.get(clientId);
  if (!client) return;

  if (client.dialog) {
    console.log(`Hanging up call for client ${clientId}`);
    client.dialog.destroy();
    client.dialog = null;
    client.ws.send(JSON.stringify({ type: 'hangup' }));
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