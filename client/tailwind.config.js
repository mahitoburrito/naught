/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        zinc: Object.fromEntries([50,100,200,300,400,500,600,700,800,900,950].map((shade) => [shade, `rgb(var(--zinc-${shade}) / <alpha-value>)`])),
        white: 'rgb(var(--contrast-rgb) / <alpha-value>)',
        'canvas': {
          DEFAULT: 'var(--workspace-bg)',
          dark: 'var(--workspace-bg-dark)',
          light: 'var(--surface)',
          lighter: 'var(--surface-active)'
        },
        'surface': {
          DEFAULT: 'var(--surface)',
          hover: 'var(--surface-hover)',
          active: 'var(--surface-active)'
        },
        'border': {
          DEFAULT: 'var(--workspace-border)',
          light: 'var(--line-strong)'
        },
        'accent': {
          DEFAULT: 'oklch(67% 0.13 250)',
          soft: 'oklch(67% 0.13 250 / 0.14)'
        }
      },
      fontFamily: {
        sans: ['"Founders Grotesk"', '"Archivo Variable"', 'ui-sans-serif', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'system-ui', 'sans-serif'],
        mono: ['"SF Mono"', 'ui-monospace', '"Cascadia Code"', 'Menlo', 'monospace'],
      },
      boxShadow: {
        'node': '0 2px 8px rgba(0, 0, 0, 0.3)',
        'node-hover': '0 4px 16px rgba(0, 0, 0, 0.4)',
        'glow': '0 0 20px var(--glow-color)',
      }
    },
  },
  plugins: [],
}
