import React, { useState, useRef, useEffect } from 'react';
import { Phone, PhoneOff, Settings } from 'lucide-react';

export default function SimpleSIPCall() {
  const [status, setStatus] = useState('disconnected');
  const [callActive, setCallActive] = useState(false);
  const [logs, setLogs] = useState([]);
  const [showSettings, setShowSettings] = useState(true);
  
  // SIP Configuration - separate state for each field
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('');
  const [protocol, setProtocol] = useState('wss');
  const [pilot, setPilot] = useState('');
  
  const [phoneNumber, setPhoneNumber] = useState('0143749941');
  
  const userAgentRef = useRef(null);
  const sessionRef = useRef(null);
  const remoteAudioRef = useRef(null);

  const addLog = (message) => {
    setLogs(prev => [...prev.slice(-9), `${new Date().toLocaleTimeString()}: ${message}`]);
  };

  const loadSIPjs = () => {
    return new Promise((resolve, reject) => {
      if (window.SIP) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/sip.js/0.20.0/sip.min.js';
      script.onload = resolve;
      script.onerror = reject;
      document.head.appendChild(script);
    });
  };

  const registerUA = async () => {
    try {
      if (!username || !password || !host || !port) {
        addLog('Please fill in all configuration fields');
        return;
      }

      addLog('Loading SIP.js library...');
      await loadSIPjs();

      const SIP = window.SIP;
      
      // Build WebSocket server URL
      const wsServer = `${protocol}://${host}:${port}`;
      
      // Build SIP URI
      const sipUri = `sip:${username}@${host}`;
      
      addLog(`Connecting to ${wsServer}`);
      addLog(`SIP URI: ${sipUri}`);
      
      const configuration = {
        uri: SIP.UserAgent.makeURI(sipUri),
        transportOptions: {
          server: wsServer
        },
        authorizationUsername: username,
        authorizationPassword: password,
        displayName: username,
        delegate: {
          onInvite: (invitation) => {
            addLog('Incoming call received');
            sessionRef.current = invitation;
            
            invitation.stateChange.addListener((state) => {
              addLog(`Call state: ${state}`);
              if (state === 'Established') {
                setCallActive(true);
                setupRemoteMedia(invitation);
              } else if (state === 'Terminated') {
                setCallActive(false);
                cleanupMedia();
              }
            });
          }
        }
      };

      userAgentRef.current = new SIP.UserAgent(configuration);

      userAgentRef.current.start().then(() => {
        setStatus('connected');
        addLog('✓ Connected successfully');
        setShowSettings(false);
      }).catch(err => {
        addLog(`✗ Connection error: ${err.message}`);
        setStatus('error');
      });

    } catch (error) {
      addLog(`✗ Registration error: ${error.message}`);
      setStatus('error');
    }
  };

  const makeCall = async () => {
    if (!userAgentRef.current) {
      addLog('Please connect first');
      return;
    }

    if (!phoneNumber) {
      addLog('Please enter a phone number');
      return;
    }

    try {
      const SIP = window.SIP;
      
      // Build target URI - using pilot if provided, otherwise direct number
      let targetAddress = phoneNumber;
      if (pilot) {
        targetAddress = `${phoneNumber}@${pilot}`;
      } else {
        targetAddress = `${phoneNumber}@${host}`;
      }
      
      const targetUri = `sip:${targetAddress}`;
      const target = SIP.UserAgent.makeURI(targetUri);
      
      if (!target) {
        addLog('Invalid target URI');
        return;
      }

      addLog(`Calling ${phoneNumber}...`);

      const inviter = new SIP.Inviter(userAgentRef.current, target);
      sessionRef.current = inviter;

      inviter.stateChange.addListener((state) => {
        addLog(`Call state: ${state}`);
        if (state === 'Established') {
          setCallActive(true);
          setupRemoteMedia(inviter);
          addLog('✓ Call connected');
        } else if (state === 'Terminated') {
          setCallActive(false);
          cleanupMedia();
          addLog('Call ended');
        }
      });

      const options = {
        sessionDescriptionHandlerOptions: {
          constraints: {
            audio: true,
            video: false
          }
        }
      };

      inviter.invite(options).catch(err => {
        addLog(`✗ Call failed: ${err.message}`);
      });

    } catch (error) {
      addLog(`✗ Error making call: ${error.message}`);
    }
  };

  const hangupCall = () => {
    if (sessionRef.current) {
      try {
        if (sessionRef.current.state === 'Established') {
          sessionRef.current.bye();
        } else {
          sessionRef.current.cancel();
        }
        addLog('Call ended');
      } catch (error) {
        addLog(`Hangup error: ${error.message}`);
      }
      sessionRef.current = null;
      setCallActive(false);
      cleanupMedia();
    }
  };

  const setupRemoteMedia = (session) => {
    try {
      const remoteStream = new MediaStream();
      const pc = session.sessionDescriptionHandler.peerConnection;
      
      pc.getReceivers().forEach((receiver) => {
        if (receiver.track) {
          remoteStream.addTrack(receiver.track);
        }
      });

      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = remoteStream;
        remoteAudioRef.current.play();
      }
    } catch (error) {
      addLog(`Media setup error: ${error.message}`);
    }
  };

  const cleanupMedia = () => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
  };

  const disconnect = () => {
    if (userAgentRef.current) {
      if (callActive) {
        hangupCall();
      }
      userAgentRef.current.stop();
      userAgentRef.current = null;
      setStatus('disconnected');
      addLog('Disconnected');
      setShowSettings(true);
    }
  };

  useEffect(() => {
    return () => {
      if (userAgentRef.current) {
        userAgentRef.current.stop();
      }
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-900 to-blue-800 p-8">
      <div className="max-w-2xl mx-auto">
        <div className="bg-white rounded-lg shadow-2xl p-6">
          <h1 className="text-3xl font-bold text-blue-900 mb-6 flex items-center gap-3">
            <Phone className="w-8 h-8" />
            SIP Phone
          </h1>

          {/* Settings Panel */}
          {showSettings && (
            <div className="mb-6 space-y-4 p-4 bg-slate-50 rounded-lg border border-slate-200">
              <div className="flex items-center gap-2 mb-3">
                <Settings className="w-5 h-5 text-slate-700" />
                <h2 className="text-lg font-semibold text-slate-800">Configuration</h2>
              </div>
              
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Username
                  </label>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500  text-black"
                    placeholder="username"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Password
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-black"
                    placeholder="password"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Host
                  </label>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-black"
                    placeholder="sip.example.com"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Port
                  </label>
                  <input
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-black"
                    placeholder="5060"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Protocol
                  </label>
                  <select
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-black"
                  >
                    <option value="wss">WSS (Secure)</option>
                    <option value="ws">WS (Unsecure)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1">
                    Pilot (optional)
                  </label>
                  <input
                    type="text"
                    value={pilot}
                    onChange={(e) => setPilot(e.target.value)}
                    disabled={status !== 'disconnected'}
                    className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500 text-black"
                    placeholder="pilot.example.com"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Status Display */}
          <div className="mb-6 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium text-slate-700">Status:</span>
              <span className={`px-4 py-1.5 rounded-full text-sm font-medium ${
                status === 'connected' ? 'bg-green-100 text-green-800' :
                status === 'error' ? 'bg-red-100 text-red-800' :
                'bg-slate-100 text-slate-800'
              }`}>
                {status === 'connected' ? '● Connected' : 
                 status === 'error' ? '● Error' : 
                 '○ Disconnected'}
              </span>
            </div>
            {status === 'connected' && (
              <button
                onClick={() => setShowSettings(!showSettings)}
                className="text-sm text-blue-600 hover:text-blue-700 font-medium"
              >
                {showSettings ? 'Hide' : 'Show'} Settings
              </button>
            )}
          </div>

          {/* Phone Number Input */}
          {status === 'connected' && (
            <div className="mb-6">
              <label className="block text-sm font-medium text-slate-700 mb-2">
                Phone Number
              </label>
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                disabled={callActive}
                className="w-full px-4 py-3 text-lg border-2 border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="0143749941"
              />
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3 mb-6">
            {status === 'disconnected' && (
              <button
                onClick={registerUA}
                className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold py-3 px-6 rounded-lg transition shadow-md"
              >
                Connect
              </button>
            )}
            
            {status === 'connected' && !callActive && (
              <>
                <button
                  onClick={makeCall}
                  className="flex-1 bg-green-600 hover:bg-green-700 text-white font-semibold py-3 px-6 rounded-lg transition shadow-md flex items-center justify-center gap-2"
                >
                  <Phone className="w-5 h-5" />
                  Call {phoneNumber}
                </button>
                <button
                  onClick={disconnect}
                  className="bg-slate-600 hover:bg-slate-700 text-white font-semibold py-3 px-6 rounded-lg transition shadow-md"
                >
                  Disconnect
                </button>
              </>
            )}
            
            {callActive && (
              <button
                onClick={hangupCall}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-semibold py-3 px-6 rounded-lg transition shadow-md flex items-center justify-center gap-2"
              >
                <PhoneOff className="w-5 h-5" />
                Hang Up
              </button>
            )}
          </div>

          {/* Activity Log */}
          <div className="bg-slate-900 rounded-lg p-4">
            <h3 className="text-sm font-semibold text-slate-200 mb-3">Activity Log</h3>
            <div className="space-y-1 max-h-48 overflow-y-auto">
              {logs.length === 0 ? (
                <p className="text-sm text-slate-400 italic">Waiting for activity...</p>
              ) : (
                logs.map((log, idx) => (
                  <div key={idx} className="text-xs text-slate-300 font-mono">
                    {log}
                  </div>
                ))
              )}
            </div>
          </div>

          <audio ref={remoteAudioRef} autoPlay />
        </div>
      </div>
    </div>
  );
}