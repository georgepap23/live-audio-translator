#!/bin/bash

# start-ngrok-backend.sh - Start ngrok tunnel for BACKEND (port 3000)
# Usage: ./bin/start-ngrok-backend.sh

PORT=3000

echo "=================================================="
echo "Starting ngrok tunnel for BACKEND"
echo "=================================================="
echo ""
echo "Port: $PORT (Backend API + WebSocket)"
echo "Account: Backend (Account 2)"
echo ""

# Check if ngrok is installed
if ! command -v ngrok &> /dev/null; then
    echo "❌ ngrok is not installed!"
    echo ""
    echo "Install ngrok:"
    echo "  macOS:   brew install ngrok"
    echo "  Linux:   snap install ngrok"
    echo ""
    exit 1
fi

echo "✓ ngrok is installed"
echo ""

# Find ngrok.yml in project root
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NGROK_CONFIG="$PROJECT_ROOT/ngrok.yml"

if [ ! -f "$NGROK_CONFIG" ]; then
    echo "❌ ngrok.yml not found in project root!"
    echo ""
    echo "Please create ngrok.yml with backend authtoken"
    exit 1
fi

# Extract backend authtoken from config
AUTHTOKEN=$(grep "^authtoken_backend:" "$NGROK_CONFIG" | awk '{print $2}' | tr -d '"' | tr -d "'")

if [ -z "$AUTHTOKEN" ]; then
    echo "❌ Could not find authtoken_backend in ngrok.yml!"
    echo ""
    echo "Make sure ngrok.yml contains:"
    echo "authtoken_backend: YOUR_TOKEN_HERE"
    exit 1
fi

echo "✓ Using authtoken from ngrok.yml (backend account)"
echo ""
echo "Starting tunnel to http://localhost:$PORT..."
echo ""
echo "=================================================="
echo "IMPORTANT: Keep this terminal window open!"
echo "=================================================="
echo ""
echo "Once ngrok starts:"
echo "1. Copy the HTTPS 'Forwarding' URL (e.g., https://xyz789.ngrok-free.app)"
echo "2. Add to .env:"
echo "   VITE_BACKEND_URL=https://your-backend-url.ngrok-free.app"
echo "3. Restart your FRONTEND server (Terminal 2)"
echo ""

# Start ngrok tunnel with explicit authtoken
ngrok http $PORT --authtoken="$AUTHTOKEN"

