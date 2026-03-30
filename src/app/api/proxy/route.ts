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
