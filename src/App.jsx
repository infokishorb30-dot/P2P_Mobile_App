import { useState, useEffect, useRef } from 'react'
import Peer from 'peerjs'
import './App.css'

const MAX_MESSAGE_LENGTH = 500
const EMOJIS = ['😄','😂','❤️','👍','🎉','🔥','😢','😮','🙏','👏','😍','🤔','✅','👋','🤝','💯']

function App() {
  // -- State --
  const [myId, setMyId] = useState('')
  const [screen, setScreen] = useState('setup')
  const [status, setStatus] = useState('')
  const [errorObj, setErrorObj] = useState(null)
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [isCopied, setIsCopied] = useState(false)
  const [customIdObj, setCustomIdObj] = useState('')
  
  // Multi-chat states
  const [activeChatId, setActiveChatId] = useState(null)
  const [contacts, setContacts] = useState(() => {
    const saved = localStorage.getItem('p2p_contacts')
    return saved ? JSON.parse(saved) : {}
  })
  const [sessions, setSessions] = useState(() => {
    const saved = localStorage.getItem('p2p_sessions')
    return saved ? JSON.parse(saved) : {}
  })

  const [inputValue, setInputValue] = useState('')
  const [showEmojiPicker, setShowEmojiPicker] = useState(false)
  const [isConnecting, setIsConnecting] = useState(false)
  const [newPeerId, setNewPeerId] = useState('') // For sidebar new chat input

  // -- Refs --
  const peerRef = useRef(null)
  const connectionsRef = useRef({}) // { [peerId]: PeerJS.DataConnection }
  const messageQueueRef = useRef({}) // { [peerId]: string[] }
  const reconnectAttemptsRef = useRef({})
  const reconnectTimeoutRef = useRef({})
  
  const messagesEndRef = useRef(null)
  const inputRef = useRef(null)

  // Auto-scroll messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [sessions, activeChatId])

  // Save state
  useEffect(() => {
    localStorage.setItem('p2p_contacts', JSON.stringify(contacts))
    localStorage.setItem('p2p_sessions', JSON.stringify(sessions))
  }, [contacts, sessions])

  // -- Peer Initialization --
  const initializePeer = (customId) => {
    if (peerRef.current) peerRef.current.destroy()
    setStatus('Initializing...')

    const peer = new Peer(customId)
    peerRef.current = peer

    peer.on('open', (id) => {
      setMyId(id)
      setScreen('main')
      setStatus('Ready')
      setErrorObj(null)
      autoReconnectKnownPeers()
    })

    peer.on('connection', handleIncomingConnection)

    peer.on('error', (err) => {
      console.error('Peer error:', err)
      if (err.type === 'unavailable-id') {
        setErrorObj({ message: 'That name is already taken. Please choose another.' })
        setStatus('')
        return
      }
      if (err.type === 'peer-unavailable') {
        setErrorObj({ message: 'Peer not found. Check the ID and try again.' })
        setIsConnecting(false)
        return
      }
      if (err.type === 'disconnected') {
        setErrorObj({ message: 'Connection lost. Attempting to reconnect...' })
        // Attempt global reconnect? Handled usually per-peer
        return
      }
      setErrorObj({ message: `Error: ${err.type}. Please try again.` })
      setIsConnecting(false)
    })
  }

  // Network Events
  useEffect(() => {
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => {
      setIsOnline(false)
      setErrorObj({ message: 'No internet connection.' })
    }
    const handleBeforeUnload = () => {
      Object.values(connectionsRef.current).forEach(c => c.open && c.close())
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [])

  // Auto-reconnect known peers gracefully if they are missing
  const autoReconnectKnownPeers = () => {
    Object.keys(contacts).forEach(pid => {
      if (!connectionsRef.current[pid] || !connectionsRef.current[pid].open) {
        attemptReconnect(pid)
      }
    })
  }

  // Set contact online status
  const updateContactStatus = (id, isOnlineStatus) => {
    setContacts(prev => {
      const existing = prev[id] || { id, displayName: id, unread: 0, lastActivity: Date.now() }
      return { ...prev, [id]: { ...existing, isOnline: isOnlineStatus, lastActivity: Date.now() } }
    })
  }

  // -- Connection Handlers --
  const handleIncomingConnection = (connection) => {
    const pid = connection.peer
    connectionsRef.current[pid] = connection
    updateContactStatus(pid, true)
    setupConnectionListeners(connection)
  }

  const connectToPeer = () => {
    const pid = newPeerId.trim()
    if (!pid || !peerRef.current) return
    if (pid === myId) {
      setErrorObj({ message: "Can't connect to yourself." })
      return
    }
    setIsConnecting(true)
    setErrorObj(null)
    
    // Create connection
    const connection = peerRef.current.connect(pid, { reliable: true })
    connectionsRef.current[pid] = connection
    updateContactStatus(pid, false) // Pending
    setActiveChatId(pid)
    
    setupConnectionListeners(connection)

    setTimeout(() => {
      if (connection && !connection.open) {
        setErrorObj({ message: `Connection to ${pid} timed out.` })
        setIsConnecting(false)
      }
    }, 15000)
  }

  const setupConnectionListeners = (connection) => {
    const pid = connection.peer

    connection.on('open', () => {
      setIsConnecting(false)
      updateContactStatus(pid, true)
      reconnectAttemptsRef.current[pid] = 0
      
      // Flush queue
      const queue = messageQueueRef.current[pid] || []
      while (queue.length > 0) {
        const msg = queue.shift()
        try { connection.send(msg) } catch { queue.unshift(msg); break }
      }
    })

    connection.on('data', (data) => {
      updateContactStatus(pid, true) // Keep active
      setSessions(prev => ({
        ...prev,
        [pid]: [...(prev[pid] || []), { sender: 'peer', text: data, timestamp: Date.now() }]
      }))
      
      // Update unread count if not active
      setContacts(prev => {
        if (activeChatId === pid) return prev
        const existing = prev[pid]
        return { ...prev, [pid]: { ...existing, unread: (existing?.unread || 0) + 1 } }
      })
    })

    connection.on('close', () => {
      updateContactStatus(pid, false)
      delete connectionsRef.current[pid]
    })

    connection.on('error', (err) => {
      console.error(`Connection error with ${pid}:`, err)
      updateContactStatus(pid, false)
      attemptReconnect(pid)
    })
  }

  const attemptReconnect = (pid) => {
    if (reconnectTimeoutRef.current[pid]) clearTimeout(reconnectTimeoutRef.current[pid])
    
    const attempts = reconnectAttemptsRef.current[pid] || 0
    if (attempts >= 5) return // Max retries
    
    reconnectAttemptsRef.current[pid] = attempts + 1
    const delay = Math.pow(2, attempts + 1) * 1000
    
    reconnectTimeoutRef.current[pid] = setTimeout(() => {
      if (!isOnline || !peerRef.current) return
      if (!connectionsRef.current[pid] || !connectionsRef.current[pid].open) {
        const newConn = peerRef.current.connect(pid, { reliable: true })
        connectionsRef.current[pid] = newConn
        setupConnectionListeners(newConn)
      }
    }, delay)
  }

  // -- Messaging --
  const sendMessage = (e, customText) => {
    if (e?.preventDefault) e.preventDefault()
    if (!activeChatId) return

    const text = customText || inputValue
    if (!text.trim() || text.length > MAX_MESSAGE_LENGTH) return
    
    const conn = connectionsRef.current[activeChatId]
    const msgObj = { sender: 'me', text, timestamp: Date.now() }
    let isQueued = false

    if (!conn || !conn.open) {
      if (!messageQueueRef.current[activeChatId]) messageQueueRef.current[activeChatId] = []
      messageQueueRef.current[activeChatId].push(text)
      isQueued = true
      // Trigger reconnect request
      attemptReconnect(activeChatId)
    } else {
      try {
        conn.send(text)
      } catch (err) {
        if (!messageQueueRef.current[activeChatId]) messageQueueRef.current[activeChatId] = []
        messageQueueRef.current[activeChatId].push(text)
        isQueued = true
      }
    }

    setSessions(prev => ({
        ...prev,
        [activeChatId]: [...(prev[activeChatId] || []), { ...msgObj, queued: isQueued }]
    }))
    
    setInputValue('')
    setShowEmojiPicker(false)
    updateContactStatus(activeChatId, contacts[activeChatId]?.isOnline || false)
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) sendMessage(e)
  }

  // Queue Retry loop for all contacts
  useEffect(() => {
    const retryInterval = setInterval(() => {
      Object.keys(messageQueueRef.current).forEach(pid => {
        const queue = messageQueueRef.current[pid]
        const conn = connectionsRef.current[pid]
        if (conn && conn.open && queue && queue.length > 0) {
          const queuedMsg = queue[0]
          try {
            conn.send(queuedMsg)
            queue.shift()
            setSessions((prev) => {
              const updated = { ...prev }
              const chat = [...(updated[pid] || [])]
              for (let i = chat.length - 1; i >= 0; i--) {
                if (chat[i].text === queuedMsg && chat[i].queued) {
                  chat[i] = { ...chat[i], queued: false }
                  break
                }
              }
              updated[pid] = chat
              return updated
            })
          } catch (err) { /* ignore */ }
        }
      })
    }, 1000)
    return () => clearInterval(retryInterval)
  }, [])

  // -- UI Helpers --
  const handleSelectContact = (pid) => {
    setActiveChatId(pid)
    setContacts(prev => ({ ...prev, [pid]: { ...prev[pid], unread: 0 } }))
  }

  const copyId = () => {
    navigator.clipboard.writeText(myId)
    setIsCopied(true)
    setTimeout(() => setIsCopied(false), 2000)
  }

  const resetId = () => {
    if (peerRef.current) peerRef.current.destroy()
    setMyId(''); setScreen('setup'); setActiveChatId(null)
    setInputValue(''); setCustomIdObj(''); setNewPeerId(''); setErrorObj(null)
    // We intentionally don't clear localStorage contacts/sessions to preserve history
  }

  const formatTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  // ─── SCREENS ────────────────────────────────────────────────

  const renderSetupScreen = () => (
    <div className="wa-setup-screen">
      <div className="wa-setup-card">
        <div className="wa-setup-icon">
          <svg viewBox="0 0 60 60" fill="none" xmlns="http://www.w3.org/2000/svg" width="56" height="56">
            <circle cx="30" cy="30" r="30" fill="#25D366"/>
            <path d="M30 12C20.06 12 12 20.06 12 30c0 3.19.86 6.19 2.38 8.77L12 48l9.5-2.35A17.93 17.93 0 0030 48c9.94 0 18-8.06 18-18S39.94 12 30 12zm9.18 24.82c-.38 1.08-2.24 2.08-3.06 2.14-.83.06-1.62.36-5.44-1.12-4.6-1.78-7.56-6.44-7.78-6.74-.22-.3-1.8-2.4-1.8-4.58s1.14-3.24 1.56-3.68c.38-.4.84-.5 1.12-.5.28 0 .56 0 .8.02.26.02.62-.1.96.74.38.9 1.28 3.12 1.4 3.34.12.22.2.5.04.8-.16.3-.24.5-.48.76-.24.28-.5.62-.72.84-.24.24-.48.5-.2.98.28.48 1.24 2.04 2.66 3.3 1.82 1.62 3.36 2.12 3.84 2.36.48.24.76.2 1.04-.12.28-.34 1.2-1.4 1.52-1.88.32-.48.64-.4 1.08-.24.44.16 2.8 1.32 3.28 1.56.48.24.8.36.92.56.12.2.12 1.14-.26 2.22z" fill="white"/>
          </svg>
        </div>
        <h1 className="wa-setup-title">P2P Chat</h1>
        <p className="wa-setup-sub">Choose a display name to start chatting</p>
        <form onSubmit={e => { e.preventDefault(); if(customIdObj.trim()) initializePeer(customIdObj.trim()) }} className="wa-setup-form">
          <div className="wa-input-group">
            <input
              type="text"
              placeholder="Your name (e.g. Alice)"
              value={customIdObj}
              onChange={e => setCustomIdObj(e.target.value)}
              className="wa-text-input"
              autoFocus
              maxLength={30}
            />
          </div>
          <button type="submit" className="wa-primary-btn wa-setup-btn" disabled={!customIdObj.trim()}>Start chatting</button>
        </form>
        {errorObj && <div className="wa-error-msg">{errorObj.message}</div>}
      </div>
    </div>
  )

  const renderSidebar = () => (
    <div className="wa-sidebar">
      <div className="wa-sidebar-header">
        <div className="wa-avatar wa-avatar-lg" title={myId}>{myId[0]?.toUpperCase()}</div>
        <div className="wa-sidebar-header-actions">
          <button className="wa-icon-btn" onClick={resetId} title="Change Name/Logout">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
        </div>
      </div>

      <div className="wa-connect-your-id">
        <div className="wa-your-id-label">Your P2P ID</div>
        <div className="wa-your-id-row" onClick={copyId} title="Click to copy">
          <span className="wa-your-id-value">{myId}</span>
          <button className="wa-copy-btn">
            {isCopied ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#00A884" strokeWidth="2.5"><path d="M20 6L9 17l-5-5"/></svg> : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>}
          </button>
        </div>
      </div>

      <div className="wa-search-bar" style={{ margin: '8px 12px 0 12px' }}>
        <input 
          type="text" 
          placeholder="New chat (Enter Peer ID)" 
          className="wa-search-input" 
          value={newPeerId}
          onChange={e => setNewPeerId(e.target.value)}
          onKeyDown={e => { if(e.key === 'Enter') { connectToPeer(); setNewPeerId('') } }}
        />
        <button className="wa-icon-btn" style={{width:'28px', height:'28px'}} onClick={() => { connectToPeer(); setNewPeerId('') }} disabled={!newPeerId.trim() || isConnecting}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
      </div>
      
      {errorObj && <div className="wa-error-msg wa-error-msg--sm">{errorObj.message}</div>}

      <div className="wa-contact-list">
        {Object.values(contacts).sort((a,b) => b.lastActivity - a.lastActivity).map(contact => (
          <div key={contact.id} className={`wa-contact-item ${activeChatId === contact.id ? 'active' : ''}`} onClick={() => handleSelectContact(contact.id)}>
            <div className="wa-avatar">{contact.displayName[0]?.toUpperCase()}</div>
            <div className="wa-contact-info">
              <div className="wa-contact-row">
                <span className="wa-contact-name">{contact.displayName}</span>
                {sessions[contact.id] && sessions[contact.id].length > 0 && (
                  <span className="wa-contact-time">{formatTime(sessions[contact.id][sessions[contact.id].length - 1].timestamp)}</span>
                )}
              </div>
              <div className="wa-contact-row">
                <span className="wa-contact-preview">
                  <span className={`wa-status-indicator ${contact.isOnline ? 'online' : 'offline'}`} title={contact.isOnline ? 'Online' : 'Offline'}></span>
                  {sessions[contact.id] && sessions[contact.id].length > 0 ? sessions[contact.id][sessions[contact.id].length - 1].text.substring(0, 30) : 'Start chatting...'}
                </span>
                {contact.unread > 0 && <span className="wa-contact-unread">{contact.unread}</span>}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )

  const renderWelcomePanel = () => (
    <div className="wa-welcome-panel-container">
      <div className="wa-welcome-panel">
        <div className="wa-welcome-icon">
          <svg viewBox="0 0 120 120" fill="none" xmlns="http://www.w3.org/2000/svg" width="120" height="120">
            <circle cx="60" cy="60" r="60" fill="#E9EDEF"/>
            <path d="M60 28C42.33 28 28 42.33 28 60c0 5.72 1.54 11.1 4.26 15.72L28 92l16.72-4.24A31.87 31.87 0 0060 92c17.67 0 32-14.33 32-32S77.67 28 60 28z" fill="#C9CDD0"/>
          </svg>
        </div>
        <h2 className="wa-welcome-title">P2P Chat</h2>
        <p className="wa-welcome-desc">Select a contact or enter a Peer ID to start a private, encrypted conversation. Chat histories will persist per contact even if they disconnect.</p>
        <div className="wa-e2e-note" style={{marginTop:'30px'}}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>
          End-to-end encrypted via WebRTC
        </div>
      </div>
    </div>
  )

  const renderChatPanel = () => {
    const activeContact = contacts[activeChatId]
    const activeMessages = sessions[activeChatId] || []
    
    return (
      <div className="wa-chat-container">
        {/* Header */}
        <div className="wa-chat-header">
          <button className="wa-icon-btn wa-mobile-back-btn" onClick={() => setActiveChatId(null)} title="Back to chats">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15 18 9 12 15 6"></polyline></svg>
          </button>
          <div className="wa-chat-avatar">{activeContact?.displayName[0]?.toUpperCase()}</div>
          <div className="wa-chat-header-info">
            <div className="wa-chat-peer-name">{activeContact?.displayName || activeChatId}</div>
            <div className={`wa-chat-peer-status ${activeContact?.isOnline ? 'online' : 'offline'}`}>
              {activeContact?.isOnline ? 'Online' : 'Offline'}
            </div>
          </div>
        </div>

        {/* Messages */}
        <div className="wa-messages-area" onClick={() => setShowEmojiPicker(false)}>
          {activeMessages.length === 0 && (
            <div className="wa-no-messages">
              <div className="wa-no-messages-badge">🔒 Messages are end-to-end encrypted</div>
            </div>
          )}
          {activeMessages.map((msg, i) => {
            const isMe = msg.sender === 'me'
            return (
              <div key={i} className={`wa-message-row ${isMe ? 'me' : 'peer'}`}>
                <div className={`wa-bubble ${isMe ? 'wa-bubble--me' : 'wa-bubble--peer'} ${msg.queued ? 'wa-bubble--queued' : ''}`}>
                  <p className="wa-bubble-text">{msg.text}</p>
                  <div className="wa-bubble-meta">
                    <span className="wa-bubble-time">{formatTime(msg.timestamp)}</span>
                    {isMe && (
                      <span className="wa-bubble-status">
                        {msg.queued
                          ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#8696A0" strokeWidth="2"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                          : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#53BDEB" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/><polyline points="20 6 9 17 4 12" transform="translate(-4 0)"/></svg>}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Emojis */}
        {showEmojiPicker && (
          <div className="wa-emoji-tray">
            {EMOJIS.map(emoji => (
              <button key={emoji} className="wa-emoji-btn" onClick={() => sendMessage(null, emoji)}>{emoji}</button>
            ))}
          </div>
        )}

        {/* Input */}
        <div className="wa-input-bar">
          <button className={`wa-icon-btn wa-emoji-toggle ${showEmojiPicker ? 'active' : ''}`} onClick={(e) => { e.stopPropagation(); setShowEmojiPicker(v => !v) }} title="Emoji">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M8 13s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
          </button>
          <div className="wa-input-wrapper">
            <input
              ref={inputRef}
              type="text"
              placeholder={activeContact?.isOnline ? "Type a message" : "Type a message (queued ...)"}
              value={inputValue}
              onChange={e => setInputValue(e.target.value)}
              onKeyDown={handleKeyDown}
              maxLength={MAX_MESSAGE_LENGTH}
              className="wa-message-input"
            />
          </div>
          <button className="wa-send-btn" onClick={sendMessage} disabled={!inputValue.trim()} title="Send">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="wa-app">
      {screen === 'setup' && renderSetupScreen()}
      {screen === 'main' && (
        <div className="wa-main-layout">
          {renderSidebar()}
          <div className={`wa-main-content ${activeChatId ? 'active' : ''}`}>
            {activeChatId ? renderChatPanel() : renderWelcomePanel()}
          </div>
        </div>
      )}
    </div>
  )
}

export default App
