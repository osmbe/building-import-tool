import tailwindcss from '@tailwindcss/vite'

export default defineNuxtConfig({
  alias: {
    '@': '.'
  },
  app: {
    head: {
      htmlAttrs: { class: 'dark' },
      link: [{ href: 'data:,', rel: 'icon' }],
      meta: [{ content: 'width=device-width, initial-scale=1', name: 'viewport' }],
      title: 'OSMBE - Building Mapping Tool'
    }
  },
  compatibilityDate: '2025-09-09',
  css: ['~/assets/css/main.css'],
  devServer: {
    host: '0.0.0.0', // Listen on all network interfaces (allows both localhost and 127.0.0.1)
    port: 3000
  },
  modules: ['nuxt-security'],
  runtimeConfig: {
    // Private keys (only available server-side)
    jwtSecret: process.env.JWT_SECRET,
    osmClientSecret: process.env.OSM_CLIENT_SECRET,
    dbHost: process.env.POSTGRES_HOST,
    dbPort: process.env.POSTGRES_PORT,
    dbUser: process.env.POSTGRES_USER,
    dbPassword: process.env.POSTGRES_PASSWORD,
    // Git commit of the build (Dockerfile GIT_SHA build arg), reported by /api/health/ready
    gitSha: process.env.GIT_SHA ?? 'dev',

    // Public keys (exposed to client)
    public: {
      baseURL: process.env.BASE_URL ?? '',
      osmClientId: process.env.OSM_CLIENT_ID,
      osmRedirectUri: process.env.OSM_REDIRECT_URI
    }
  },
  security: {
    contentSecurityPolicyReportOnly: true,
    corsHandler: {
      origin: [
        ...(process.env.BASE_URL ? [process.env.BASE_URL] : []),
        'http://localhost:3000',
        'http://127.0.0.1:3000'
      ]
    },
    headers: {
      contentSecurityPolicy: {
        'connect-src': [
          "'self'",
          ...(process.env.BASE_URL ? [process.env.BASE_URL] : []),
          'https://tile.openstreetmap.be',
          'https://geo.api.vlaanderen.be',
          'https://geoservices-urbis.irisnet.be',
          'https://geoservices.wallonie.be',
          'https://nominatim.openstreetmap.org',
          'http://127.0.0.1:8111', // JOSM
          'https://127.0.0.1:8112' // JOSM HTTPS
        ],
        'img-src': [
          "'self'",
          'data:',
          'https://www.openstreetmap.org', // OSM avatar
          'https://openstreetmap-user-avatars.s3.dualstack.eu-west-1.amazonaws.com', // OSM avatar
          'https://tile.openstreetmap.be',
          'https://geo.api.vlaanderen.be',
          'https://geoservices-urbis.irisnet.be',
          'https://geoservices.wallonie.be'
        ],
        'script-src': ["'self'", 'blob:'],
        'worker-src': ["'self'", 'blob:']
      }
    },
    rateLimiter: false
  },
  ssr: false,
  typescript: { strict: true, typeCheck: false },
  vite: {
    plugins: [tailwindcss()]
  }
})
