export async function turnServers(env, id) {
  const servers = [];
  if (env.TURN_URLS && env.TURN_SHARED_SECRET) {
    const urls = env.TURN_URLS.split(/\s*,\s*/).filter(url => /^turns?:/.test(url));
    if (urls.length) {
      const username = `${Math.floor(Date.now() / 1000) + 7200}:${id}`;
      const encoder = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', encoder.encode(env.TURN_SHARED_SECRET),
        { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
      const credential = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(username)))));
      servers.push({ urls, username, credential });
    }
  }
  if (env.CLOUDFLARE_TURN_KEY_ID && env.CLOUDFLARE_TURN_TOKEN) {
    try {
      const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CLOUDFLARE_TURN_KEY_ID)}/credentials/generate-ice-servers`, {
        method: 'POST', headers: { Authorization: `Bearer ${env.CLOUDFLARE_TURN_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 7200 }), signal: AbortSignal.timeout(3000),
      });
      if (response.ok) {
        const config = await response.json();
        servers.push(...config.iceServers.map(server => ({ ...server,
          urls: [server.urls].flat().filter(url => !/:53(?:\?|$)/.test(url)) })).filter(server => server.urls.length));
      }
    } catch { /* Keep the other configured ICE servers available. */ }
  }
  return servers;
}
