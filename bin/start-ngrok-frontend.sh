#!/bin/bash

# start-ngrok-frontend.sh - Start ngrok tunnel for FRONTEND (port 5173)
# Usage: ./bin/start-ngrok-frontend.sh

PORT=5173

echo "=================================================="
echo "Starting ngrok tunnel for FRONTEND"
echo "=================================================="
echo ""
echo "Port: $PORT (Frontend Dev Server)"
echo "Account: Frontend (Account 1)"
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
    echo "Please create ngrok.yml with frontend authtoken"
    exit 1
fi

# Extract frontend authtoken from config
AUTHTOKEN=$(grep "^authtoken_frontend:" "$NGROK_CONFIG" | awk '{print $2}' | tr -d '"' | tr -d "'")

if [ -z "$AUTHTOKEN" ]; then
    echo "❌ Could not find authtoken_frontend in ngrok.yml!"
    echo ""
    echo "Make sure ngrok.yml contains:"
    echo "authtoken_frontend: YOUR_TOKEN_HERE"
    exit 1
fi

echo "✓ Using authtoken from ngrok.yml (frontend account)"
echo ""
echo "Starting tunnel to http://localhost:$PORT..."
echo ""
echo "=================================================="
echo "IMPORTANT: Keep this terminal window open!"
echo "=================================================="
echo ""
echo "Once ngrok starts:"
echo "1. Copy the HTTPS 'Forwarding' URL (e.g., https://abc123.ngrok-free.app)"
echo "2. Add to .env:"
echo "   NGROK_URL=https://your-frontend-url.ngrok-free.app"
echo "3. Wait for backend tunnel in Terminal 4"
echo ""

# Start ngrok tunnel with explicit authtoken
ngrok http $PORT --authtoken="$AUTHTOKEN"

