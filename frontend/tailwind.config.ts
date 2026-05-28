import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        border:      'hsl(214 32% 91%)',
        background:  'hsl(0 0% 100%)',
        foreground:  'hsl(222 47% 11%)',
        muted:       'hsl(210 40% 96%)',
        mutedfg:     'hsl(215 16% 47%)',
        primary:     'hsl(204 90% 47%)',   // CrowdWorks blue
        primaryfg:   'hsl(210 40% 98%)',
        accent:      'hsl(204 90% 38%)',
        success:     'hsl(142 70% 40%)',
        warn:        'hsl(36 95% 55%)',
        danger:      'hsl(0 84% 60%)',
      },
      boxShadow: {
        card: '0 1px 2px rgba(15,23,42,.06), 0 1px 1px rgba(15,23,42,.04)',
      },
    },
  },
  plugins: [],
};
export default config;
