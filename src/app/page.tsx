'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function Home() {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!url.trim()) return;

    let targetUrl = url.trim();
    // Prepend https:// if protocol is missing
    if (!/^https?:\/\//i.test(targetUrl)) {
      targetUrl = 'https://' + targetUrl;
    }

    try {
      new URL(targetUrl);
    } catch {
      setError('Please enter a valid URL.');
      return;
    }

    setLoading(true);
    // Push directly to our API route which acts as the generic proxy
    router.push(`/api/proxy?url=${encodeURIComponent(targetUrl)}`);
  };

  return (
    <main className="container">
      <div className="hero animate-fade-in">
        <h1 className="title">Ghost<span>Proxy</span></h1>
        <p className="subtitle">
          Browse securely and bypass local restrictions with an invisible, fast edge proxy.
        </p>
        
        <form onSubmit={handleSubmit} className="glass-panel search-form">
          <input
            type="text"
            className="url-input"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Enter destination URL (e.g., example.com)"
            autoComplete="off"
            spellCheck="false"
            required
            disabled={loading}
          />
          <button type="submit" className="submit-btn" disabled={loading}>
            {loading ? 'Connecting...' : 'Browse'}
          </button>
        </form>
        
        {error && <div className="error-message">{error}</div>}
      </div>
    </main>
  );
}
