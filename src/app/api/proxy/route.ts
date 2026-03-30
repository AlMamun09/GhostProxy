import { NextRequest, NextResponse } from 'next/server';
import * as cheerio from 'cheerio';

// Ignore specific local TLS errors like UNABLE_TO_GET_ISSUER_CERT_LOCALLY
// often caused by local firewalls or antivirus software proxying the connection.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

export async function GET(request: NextRequest) {
  return handleProxy(request);
}

export async function POST(request: NextRequest) {
  return handleProxy(request);
}

async function handleProxy(request: NextRequest) {
  const urlParams = request.nextUrl.searchParams;
  const targetUrlStr = urlParams.get('url');

  if (!targetUrlStr) {
    return new NextResponse('Missing url parameter', { status: 400 });
  }

  try {
    const targetUrl = new URL(targetUrlStr);
    
    // Create minimal safe headers
    const proxyHeaders = new Headers();
    const userAgent = request.headers.get('user-agent');
    if (userAgent) {
      proxyHeaders.set('User-Agent', userAgent);
    }
    proxyHeaders.set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8');
    proxyHeaders.set('Accept-Language', 'en-US,en;q=0.5');
    
    // Node.js fetch automatically sets the correct host header
    // so we shouldn't manually override it, which can cause TLS errors.
    
    const requestOptions: RequestInit = {
      method: request.method,
      headers: proxyHeaders,
      redirect: 'manual', // Handle redirects defensively
    };

    if (request.method !== 'GET' && request.method !== 'HEAD' && request.body) {
      requestOptions.body = request.body;
      (requestOptions as any).duplex = 'half';
    }

    const response = await fetch(targetUrl.toString(), requestOptions);
    
    // Handle redirects manually
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (location) {
        let redirectUrl = location;
        if (location.startsWith('/')) {
            redirectUrl = targetUrl.origin + location;
        } else if (!/^https?:\/\//i.test(location)) {
            const parts = targetUrl.href.split('/');
            parts.pop();
            redirectUrl = parts.join('/') + '/' + location;
        }
        
        const proxyRedirectUrl = `${request.nextUrl.origin}/api/proxy?url=${encodeURIComponent(redirectUrl)}`;
        return NextResponse.redirect(proxyRedirectUrl, { status: response.status });
      }
    }

    // Set response headers securely
    const newHeaders = new Headers();
    response.headers.forEach((value, key) => {
      const lowerKey = key.toLowerCase();
      // Remove headers that prevent proxying or disrupt browsers after node-fetch unzipping
      const badHeaders = [
        'content-security-policy',
        'content-security-policy-report-only',
        'x-frame-options',
        'strict-transport-security',
        'content-encoding' // Node's fetch uncompresses transparently
      ];
      if (!badHeaders.includes(lowerKey)) {
        newHeaders.set(key, value);
      }
    });

    const contentType = response.headers.get('content-type') || '';
    
    // Rewrite HTML content directly
    if (contentType.includes('text/html')) {
      const htmlText = await response.text();
      const $ = cheerio.load(htmlText);

      // Utility to parse and replace URLs with the proxied equivalents
      const rewriteUrl = (originalUrl: string) => {
        if (!originalUrl || originalUrl.startsWith('data:') || originalUrl.startsWith('mailto:') || originalUrl.startsWith('tel:') || originalUrl.startsWith('javascript:')) {
          return originalUrl;
        }
        
        try {
          // Determine the absolute URL of the link/resource
          const absoluteUrl = new URL(originalUrl, targetUrl.href).href;
          return `/api/proxy?url=${encodeURIComponent(absoluteUrl)}`;
        } catch {
          return originalUrl;
        }
      };

      // Apply rewriting to all relevant DOM elements
      $('a').each((_, el) => {
        const href = $(el).attr('href');
        if (href) $(el).attr('href', rewriteUrl(href));
      });

      $('img').each((_, el) => {
        const src = $(el).attr('src');
        if (src) $(el).attr('src', rewriteUrl(src));
        
        // Remove srcset for simplicity - otherwise we have to parse and rewrite multiple URLs inside it
        const srcset = $(el).attr('srcset');
        if (srcset) $(el).removeAttr('srcset');
      });

      $('script').each((_, el) => {
        const src = $(el).attr('src');
        if (src) $(el).attr('src', rewriteUrl(src));
      });

      $('link').each((_, el) => {
        const href = $(el).attr('href');
        if (href) $(el).attr('href', rewriteUrl(href));
      });

      $('form').each((_, el) => {
        const action = $(el).attr('action');
        if (action) {
           $(el).attr('action', rewriteUrl(action));
        }
      });

      // Handle meta-redirects (crucial for sites that burst proxies using HTML redirects)
      $('meta[http-equiv="refresh"]').each((_, el) => {
        const content = $(el).attr('content');
        if (content && /url=/i.test(content)) {
          const split = content.split(/url=/i);
          if (split.length > 1) {
            $(el).attr('content', `${split[0]}url=${rewriteUrl(split[1])}`);
          }
        }
      });

      // Inject Client-Side API Interception Script for SPAs (like YouTube)
      const injectionScript = `
        (function() {
          const proxyBase = '/api/proxy?url=';
          const targetOrigin = '${targetUrl.origin}';
          const currentUrl = '${targetUrl.href}';

          function patchUrl(url) {
            if (!url || typeof url !== 'string') return url;
            if (url.startsWith('data:') || url.startsWith('mailto:') || url.startsWith('blob:') || url.startsWith('javascript:')) return url;
            try {
              const absoluteUrl = new URL(url, currentUrl).href;
              // Avoid double proxying
              if (absoluteUrl.includes(window.location.origin + '/api/proxy')) return url;
              return proxyBase + encodeURIComponent(absoluteUrl);
            } catch (e) {
              return url;
            }
          }

          // Hook native Fetch API
          const originalFetch = window.fetch;
          window.fetch = async function(...args) {
            let requestUrl = args[0];
            if (typeof requestUrl === 'string' || requestUrl instanceof URL) {
              args[0] = patchUrl(requestUrl.toString());
            } else if (requestUrl instanceof Request) {
               // Clone and rewrite the Request object
               args[0] = new Request(patchUrl(requestUrl.url), requestUrl);
            }
            return originalFetch.apply(this, args);
          };

          // Hook XMLHttpRequest
          const originalOpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function(method, url, ...rest) {
            if (typeof url === 'string') {
               url = patchUrl(url);
            }
            return originalOpen.call(this, method, url, ...rest);
          };

          // Hook History API to prevent escaping via pushState/replaceState
          const originalPushState = history.pushState;
          history.pushState = function(state, title, url) {
            if (url) url = patchUrl(url);
            return originalPushState.call(this, state, title, url);
          };

          const originalReplaceState = history.replaceState;
          history.replaceState = function(state, title, url) {
            if (url) url = patchUrl(url);
            return originalReplaceState.call(this, state, title, url);
          };

          // Aggressive document.createElement proxying for dynamically loaded scripts/imgs
          const originalCreateElement = document.createElement;
          document.createElement = function(tagName) {
            const elm = originalCreateElement.call(document, tagName);
            if (tagName.toLowerCase() === 'script' || tagName.toLowerCase() === 'img') {
                return new Proxy(elm, {
                  set: function(target, property, value) {
                    if (property === 'src' && typeof value === 'string') {
                       value = patchUrl(value);
                    }
                    target[property] = value;
                    return true;
                  }
                });
            }
            return elm;
          };
          
          Object.defineProperty(window, 'targetLocation', {
              get: function() { return currentUrl; }
          });
          
        })();
      `;

      $('<script>').text(injectionScript).prependTo('head');

      return new NextResponse($.html(), {
        status: response.status,
        headers: newHeaders,
      });
    }

    // For images, CSS, fonts, stream them entirely unaltered
    return new NextResponse(response.body, {
      status: response.status,
      headers: newHeaders,
    });

  } catch (err: any) {
    console.error('Proxy Error Full Details:', err);
    return new NextResponse(`Proxy error: ${err.message}`, { status: 500 });
  }
}
