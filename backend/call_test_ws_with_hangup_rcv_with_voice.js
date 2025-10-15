require('dotenv').config();
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');
const Srf = require('drachtio-srf');
const srf = new Srf();
const { MediaServer } = require('drachtio-fsmrf');

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

let localHost = null;
let registrationTimeout = null;
let isRegistered = false;
const activeClients = new Map();

// Connect to Freeswitch media server (for audio bridging)
const mediaServer = new MediaServer({
  address: process.env.FREESWITCH_HOST || 'localhost',
  port: process.env.FREESWITCH_PORT || 8021,
  secret: process.env.FREESWITCH_SECRET || 'ClueCon'
});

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
    endpoint: null,
    callStartTime: null,
    autoHangupTimer: null,
    audioBuffers: []
  });

  ws.on('message', async (message) => {
    try {
      // Handle binary audio data
      if (message instanceof Buffer) {
        handleAudioData(clientId, message);
        return;
      }

      const data = JSON.parse(message);
      console.log(`Received from ${clientId}:`, data.type);

      switch (data.type) {
        case 'call':
          await handleCall(clientId, data.phoneNumber);
          break;
        case 'hangup':
          await handleHangup(clientId);
          break;
        case 'audio':
          // Handle base64 encoded audio
          if (data.audio) {
            const buffer = Buffer.from(data.audio, 'base64');
            handleAudioData(clientId, buffer);
          }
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

function handleAudioData(clientId, audioBuffer) {
  const client = activeClients.get(clientId);
  if (!client || !client.endpoint) return;

  try {
    // Send audio to the media server endpoint
    // The audio should be in the correct format (PCMU/PCMA)
    client.endpoint.api('uuid_send_dtmf', client.endpoint.uuid, audioBuffer.toString('hex'));
  } catch (err) {
    console.error('Error handling audio data:', err);
  }
}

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

  try {
    // Create media endpoint first
    const endpoint = await mediaServer.createEndpoint();
    client.endpoint = endpoint;

    // Get SDP from media server
    const localSdp = endpoint.local.sdp;

    const inviteUri = `sip:${phoneNumber}@${process.env.SIP_HOST}:${process.env.SIP_PORT};transport=udp`;

    let callRejected = false;

    srf.createUAC(inviteUri,
      {
        localSdp: localSdp,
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
            client.ws.send(JSON.stringify({ 
              type: 'sdp-offer',
              sdp: localSdp 
            }));
          }
        },
        cbProvisional: (res) => {
          console.log(`📞 Provisional: ${res.status} ${res.reason} for ${clientId}`);
          
          if (res.status === 180 || res.status === 183) {
            client.ws.send(JSON.stringify({ type: 'ringing' }));
          }
        }
      },
      async (err, dialog) => {
        if (err) {
          const status = err.status;
          const reason = err.reason || '';
          
          callRejected = true;
          console.log(`❌ Call failed: ${status} ${reason}`);
          
          // Clean up endpoint
          if (client.endpoint) {
            client.endpoint.destroy();
            client.endpoint = null;
          }
          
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
          }
          
          client.ws.send(JSON.stringify({ 
            type: rejectionType,
            status: status,
            message: message
          }));
          
          return;
        }

        // Call answered - connect media
        client.callStartTime = Date.now();
        client.dialog = dialog;
        
        // Modify endpoint with remote SDP
        await endpoint.modify(dialog.remote.sdp);
        
        console.log(`✅ Call connected for ${clientId}`);
        client.ws.send(JSON.stringify({ 
          type: 'answered',
          sdp: dialog.remote.sdp
        }));

        // Listen for audio from the endpoint (receiver's voice)
        endpoint.on('audio', (audioData) => {
          // Send audio to client via WebSocket
          client.ws.send(JSON.stringify({
            type: 'audio',
            audio: audioData.toString('base64')
          }));
        });

        dialog.on('destroy', (msg) => {
          if (callRejected) return;
          
          if (client.autoHangupTimer) {
            clearTimeout(client.autoHangupTimer);
            client.autoHangupTimer = null;
          }

          // Clean up endpoint
          if (client.endpoint) {
            client.endpoint.destroy();
            client.endpoint = null;
          }

          const duration = (Date.now() - client.callStartTime) / 1000;
          const remoteBye = msg && msg.source === 'network';
          
          console.log(`Call ended for ${clientId}: duration=${duration.toFixed(1)}s`);
          
          if (duration < 3) {
            client.ws.send(JSON.stringify({ 
              type: 'call-rejected',
              message: 'User rejected the call',
              duration: duration.toFixed(1)
            }));
          } else if (duration < 5 && remoteBye) {
            client.ws.send(JSON.stringify({ 
              type: 'call-ended-early',
              message: 'Call ended quickly',
              duration: duration.toFixed(1)
            }));
          } else if (remoteBye) {
            client.ws.send(JSON.stringify({ 
              type: 'remote-hangup',
              message: 'Remote party ended the call',
              duration: duration.toFixed(1)
            }));
          } else {
            client.ws.send(JSON.stringify({ 
              type: 'hangup',
              message: 'Call ended',
              duration: duration.toFixed(1)
            }));
          }
          
          client.dialog = null;
          client.callStartTime = null;
        });

        client.autoHangupTimer = setTimeout(() => {
          if (dialog && !dialog.destroyed) {
            console.log(`⏱️ Auto-hangup timer expired for ${clientId}`);
            dialog.destroy();
          }
        }, 30000);
      }
    );
  } catch (err) {
    console.error('Error making call:', err);
    client.ws.send(JSON.stringify({ type: 'error', message: err.message }));
  }
}

async function handleHangup(clientId) {
  const client = activeClients.get(clientId);
  if (!client) return;

  if (client.autoHangupTimer) {
    clearTimeout(client.autoHangupTimer);
    client.autoHangupTimer = null;
  }

  if (client.endpoint) {
    client.endpoint.destroy();
    client.endpoint = null;
  }

  if (client.dialog && !client.dialog.destroyed) {
    console.log(`Hanging up call for client ${clientId}`);
    client.dialog.destroy();
    client.dialog = null;
    client.callStartTime = null;
  }
}

// REST API endpoints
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
    
    activeClients.forEach((client, clientId) => {
      if (client.autoHangupTimer) {
        clearTimeout(client.autoHangupTimer);
      }
      if (client.endpoint) {
        client.endpoint.destroy();
      }
      if (client.dialog && !client.dialog.destroyed) {
        client.dialog.destroy();
      }
    });
    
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