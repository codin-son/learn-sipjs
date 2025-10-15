import React, { useState, useEffect, useRef } from 'react';
import { Phone, PhoneOff, PhoneCall, Loader } from 'lucide-react';

const SIPClient = () => {
  const [connected, setConnected] = useState(false);
  const [callState, setCallState] = useState('idle'); // idle, calling, ringing, active
  const [phoneNumber, setPhoneNumber] = useState('');
  const [statusMessage, setStatusMessage] = useState('Disconnected');
  const [logs, setLogs] = useState([]);
  
  const ws = useRef(null);
  const clientId = useRef(null);

  useEffect(() => {
    connectWebSocket();
    
    return () => {
      if (ws.current) {
        ws.current.close();
      }
    };
  }, []);

  const addLog = (message) => {
    const timestamp = new Date().toLocaleTimeString();
    setLogs(prev => [...prev, `[${timestamp}] ${message}`]);
  };

  const connectWebSocket = () => {
    // Change this to your server URL
    const wsUrl = 'ws://localhost:3001';
    
    addLog('Connecting to server...');
    ws.current = new WebSocket(wsUrl);

    ws.current.onopen = () => {
      setConnected(true);
      setStatusMessage('Connected');
      addLog('Connected to server');
    };

    ws.current.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        handleServerMessage(data);
      } catch (err) {
        console.error('Error parsing message:', err);
      }
    };

    ws.current.onerror = (error) => {
      addLog('WebSocket error: ' + error.message);
      setStatusMessage('Connection error');
    };

    ws.current.onclose = () => {
      setConnected(false);
      setStatusMessage('Disconnected');
      addLog('Disconnected from server');
      
      // Attempt reconnection after 3 seconds
      setTimeout(() => {
        if (ws.current?.readyState === WebSocket.CLOSED) {
          addLog('Attempting to reconnect...');
          connectWebSocket();
        }
      }, 3000);
    };
  };

  const handleServerMessage = (data) => {
  console.log('Received:', data);
  
  switch (data.type) {
    case 'connected':
      clientId.current = data.clientId;
      addLog(`Connected with ID: ${data.clientId}`);
      if (data.registered) {
        setStatusMessage('Connected & Registered');
      } else {
        setStatusMessage('Connected (Not Registered)');
      }
      break;
      
    case 'ringing':
      setCallState('ringing');
      setStatusMessage('Ringing...');
      addLog('Call is ringing');
      break;
      
    case 'answered':
      setCallState('active');
      setStatusMessage('Call active');
      addLog('Call answered');
      break;
      
    case 'hangup':
      setCallState('idle');
      setStatusMessage('Call ended');
      addLog('Call ended');
      break;
      
    case 'remote-hangup':
      setCallState('idle');
      setStatusMessage('Call ended by receiver');
      addLog('Call ended by receiver');
      break;
      
    case 'call-failed':
      setCallState('idle');
      setStatusMessage('Call failed');
      addLog(`Call failed: ${data.message}`);
      break;
      
    case 'error':
      addLog(`Error: ${data.message}`);
      setStatusMessage(`Error: ${data.message}`);
      break;
      
    default:
      console.log('Unknown message type:', data.type);
  }
};

  const makeCall = () => {
    console.log("masuk call function");
    
    if (!connected) {
      addLog('Not connected to server');
      console.log("connection lost");
      return;
    }
    
    if (!phoneNumber) {
      addLog('Please enter a phone number');
      console.log("no phone takde");
      return;
    }

    setCallState('calling');
    setStatusMessage('Calling...');
    addLog(`Calling ${phoneNumber}...`);
    console.log("try call");
    
    ws.current.send(JSON.stringify({
      type: 'call',
      phoneNumber: phoneNumber
    }));
  };

  const hangupCall = () => {
    if (callState === 'idle') return;
    
    addLog('Hanging up...');
    setCallState('idle');
    setStatusMessage('Hanging up...');
    
    ws.current.send(JSON.stringify({
      type: 'hangup'
    }));
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && callState === 'idle') {
      makeCall();
    }
  };

  const getCallStateColor = () => {
    switch (callState) {
      case 'calling':
      case 'ringing':
        return 'bg-yellow-500';
      case 'active':
        return 'bg-green-500';
      default:
        return 'bg-gray-500';
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 p-8">
      <div className="max-w-4xl mx-auto">
        <div className="bg-white rounded-2xl shadow-xl p-8">
          {/* Header */}
          <div className="flex items-center justify-between mb-8">
            <h1 className="text-3xl font-bold text-gray-800">SIP Test Client</h1>
            <div className="flex items-center gap-2">
              <div className={`w-3 h-3 rounded-full ${connected ? 'bg-green-500' : 'bg-red-500'} animate-pulse`}></div>
              <span className="text-sm font-medium text-gray-600">{statusMessage}</span>
            </div>
          </div>

          {/* Phone Interface */}
          <div className="bg-gradient-to-br from-indigo-500 to-purple-600 rounded-xl p-8 mb-6">
            <div className="text-center mb-6">
              <div className={`inline-flex p-4 rounded-full ${getCallStateColor()} mb-4`}>
                {callState === 'calling' || callState === 'ringing' ? (
                  <Loader className="w-12 h-12 text-white animate-spin" />
                ) : callState === 'active' ? (
                  <PhoneCall className="w-12 h-12 text-white" />
                ) : (
                  <Phone className="w-12 h-12 text-white" />
                )}
              </div>
              
              <p className="text-white text-lg font-medium">
                {callState === 'idle' ? 'Ready to call' :
                 callState === 'calling' ? 'Calling...' :
                 callState === 'ringing' ? 'Ringing...' :
                 'Call in progress'}
              </p>
            </div>

            <div className="max-w-md mx-auto">
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                onKeyPress={handleKeyPress}
                placeholder="Enter phone number (e.g., +60143749941)"
                disabled={callState !== 'idle'}
                className="w-full px-4 py-3 rounded-lg mb-4 text-gray-800 text-center text-xl font-semibold focus:outline-none focus:ring-2 focus:ring-white disabled:bg-gray-200 disabled:text-gray-500"
              />

              <div className="flex gap-3">
                {callState === 'idle' ? (
                  <button
                    onClick={makeCall}
                    disabled={!connected || !phoneNumber}
                    className="flex-1 bg-green-500 hover:bg-green-600 disabled:bg-gray-400 text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                  >
                    <Phone className="w-5 h-5" />
                    Call
                  </button>
                ) : (
                  <button
                    onClick={hangupCall}
                    className="flex-1 bg-red-500 hover:bg-red-600 text-white font-semibold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2"
                  >
                    <PhoneOff className="w-5 h-5" />
                    Hang Up
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Status Info */}
          <div className="bg-gray-50 rounded-lg p-4 mb-6">
            <div className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <span className="text-gray-600">Connection:</span>
                <span className="ml-2 font-semibold text-gray-800">
                  {connected ? 'Connected' : 'Disconnected'}
                </span>
              </div>
              <div>
                <span className="text-gray-600">Call State:</span>
                <span className="ml-2 font-semibold text-gray-800 capitalize">
                  {callState}
                </span>
              </div>
              <div>
                <span className="text-gray-600">Client ID:</span>
                <span className="ml-2 font-mono text-xs text-gray-800">
                  {clientId.current || 'N/A'}
                </span>
              </div>
            </div>
          </div>

          {/* Logs */}
          <div className="bg-gray-900 rounded-lg p-4 h-64 overflow-y-auto">
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-sm font-semibold text-gray-400">Activity Log</h3>
              <button
                onClick={() => setLogs([])}
                className="text-xs text-gray-500 hover:text-gray-300"
              >
                Clear
              </button>
            </div>
            <div className="space-y-1 font-mono text-xs">
              {logs.length === 0 ? (
                <p className="text-gray-500">No activity yet...</p>
              ) : (
                logs.map((log, idx) => (
                  <div key={idx} className="text-green-400">
                    {log}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Instructions */}
        <div className="mt-6 bg-white rounded-lg shadow p-6">
          <h3 className="font-semibold text-gray-800 mb-3">Setup Instructions:</h3>
          <ol className="list-decimal list-inside space-y-2 text-sm text-gray-600">
            <li>Ensure your WebSocket server is running on localhost:3001</li>
            <li>Make sure drachtio server is connected and registered</li>
            <li>Enter a phone number in international format (e.g., +60143749941)</li>
            <li>Click Call to initiate the call</li>
            <li>Monitor the logs for call progress</li>
          </ol>
        </div>
      </div>
    </div>
  );
};

export default SIPClient;