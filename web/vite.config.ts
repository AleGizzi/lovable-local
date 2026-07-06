import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5599,
    proxy: {
      "/api": "http://127.0.0.1:3939",
      "/ws": { target: "ws://127.0.0.1:3939", ws: true },
    },
  },
});
