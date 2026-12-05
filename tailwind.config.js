/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './views/**/*.ejs',
    './public/**/*.html',
    './public/assets/js/**/*.js'
  ],
  corePlugins: {
    preflight: false
  },
  theme: {
    extend: {
      colors: {
        'kov-pine': '#166534',
        'kov-pine-hover': '#14532d',
        'kov-linen': '#f6f5f1',
        'kov-paper': '#fcfbf9',
        'kov-ink': '#2c3a32',
        'kov-hairline': '#e2e8f0'
      },
      fontFamily: {
        sans: ['Plus Jakarta Sans', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'IBM Plex Mono', 'monospace']
      }
    }
  },
  plugins: []
};
