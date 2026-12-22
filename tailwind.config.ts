import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        navy: {
          950: "#050a18",
          900: "#0a1128",
          850: "#0d1632",
          800: "#111c3d",
          700: "#1a2752",
          600: "#26366b",
        },
        cyan: {
          glow: "#22d3ee",
        },
        violet: {
          glow: "#a78bfa",
        },
      },
      fontFamily: {
        sans: ["Inter", "Segoe UI", "system-ui", "sans-serif"],
        display: ["Space Grotesk", "Inter", "Segoe UI", "system-ui", "sans-serif"],
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(34,211,238,0.15), 0 8px 30px -12px rgba(34,211,238,0.25)",
      },
    },
  },
  plugins: [],
};

export default config;
