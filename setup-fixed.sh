#!/bin/bash

# Aider Local MCP Server - Fixed Setup Script
# Handles memory limits and provides better error handling

set -e  # Exit on error

echo "🚀 Aider Local MCP Server Setup (Fixed)"
echo "========================================"
echo ""

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check prerequisites
echo "📋 Checking prerequisites..."

# Check Node.js
if ! command -v node &> /dev/null; then
    echo -e "${RED}❌ Node.js not found!${NC}"
    echo "Please install Node.js 18+ from https://nodejs.org/"
    exit 1
fi

NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    echo -e "${RED}❌ Node.js version too old (need 18+, have $NODE_VERSION)${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Node.js $(node -v)${NC}"

# Check npm
if ! command -v npm &> /dev/null; then
    echo -e "${RED}❌ npm not found!${NC}"
    exit 1
fi
echo -e "${GREEN}✓ npm $(npm -v)${NC}"

# Check Python & pip
if ! command -v python3 &> /dev/null; then
    echo -e "${YELLOW}⚠️  Python3 not found - needed for Aider${NC}"
else
    echo -e "${GREEN}✓ Python $(python3 --version)${NC}"
fi

# Check if Aider is installed
if ! command -v aider &> /dev/null; then
    echo -e "${YELLOW}⚠️  Aider not found${NC}"
    read -p "Install Aider now? (y/n) " -n 1 -r
    echo
    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo "Installing Aider..."
        pip install aider-chat || pip3 install aider-chat
    else
        echo -e "${RED}Aider is required. Install with: pip install aider-chat${NC}"
        exit 1
    fi
else
    echo -e "${GREEN}✓ Aider $(aider --version 2>&1 | head -1)${NC}"
fi

# Check LM Studio
echo ""
echo "🔍 Checking LM Studio..."
LM_STUDIO_URL="${LM_STUDIO_URL:-http://localhost:1234}"

if curl -s --connect-timeout 3 "${LM_STUDIO_URL}/v1/models" > /dev/null 2>&1; then
    echo -e "${GREEN}✓ LM Studio API responding at ${LM_STUDIO_URL}${NC}"
    
    # Check if Qwen model is loaded
    if curl -s "${LM_STUDIO_URL}/v1/models" | grep -q "qwen"; then
        echo -e "${GREEN}✓ Qwen model detected${NC}"
    else
        echo -e "${YELLOW}⚠️  Qwen model not detected${NC}"
        echo "Make sure to load qwen2.5-coder-7b-instruct in LM Studio"
    fi
else
    echo -e "${YELLOW}⚠️  Cannot connect to LM Studio at ${LM_STUDIO_URL}${NC}"
    echo "Please ensure:"
    echo "  1. LM Studio is running"
    echo "  2. API server is enabled (Settings → Server)"
    echo "  3. Model is loaded"
    read -p "Continue anyway? (y/n) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

# Clean old builds
echo ""
echo "🧹 Cleaning old builds..."
rm -rf node_modules dist package-lock.json 2>/dev/null || true
echo -e "${GREEN}✓ Clean${NC}"

# Install Node dependencies with better error handling
echo ""
echo "📦 Installing Node.js dependencies..."

# Use --legacy-peer-deps to avoid dependency conflicts
npm install --legacy-peer-deps --no-audit --no-fund

if [ $? -ne 0 ]; then
    echo -e "${RED}❌ npm install failed${NC}"
    echo ""
    echo "Trying alternative installation method..."
    npm install --force --no-audit --no-fund
    
    if [ $? -ne 0 ]; then
        echo -e "${RED}❌ Installation failed. Please try manually:${NC}"
        echo "npm install --legacy-peer-deps"
        exit 1
    fi
fi
echo -e "${GREEN}✓ Dependencies installed${NC}"

# Build TypeScript with increased memory limit
echo ""
echo "🔨 Building TypeScript (with increased memory limit)..."

# Increase Node.js heap size to 4GB for the build
export NODE_OPTIONS="--max-old-space-size=4096"

# Try building with TypeScript directly (faster, less memory)
if command -v tsc &> /dev/null; then
    echo "Using local tsc..."
    npx tsc
else
    echo "Using npm run build..."
    npm run build
fi

if [ $? -ne 0 ]; then
    echo -e "${RED}❌ Build failed${NC}"
    echo ""
    echo "Trying alternative build method..."
    
    # Try with even more memory
    export NODE_OPTIONS="--max-old-space-size=8192"
    npm run build
    
    if [ $? -ne 0 ]; then
        echo -e "${RED}❌ Build still failing. This might be a system memory issue.${NC}"
        echo ""
        echo "Quick fix: Use pre-compiled JavaScript instead:"
        echo "1. Skip the build for now"
        echo "2. I'll help you create a JavaScript version"
        exit 1
    fi
fi

# Reset NODE_OPTIONS
unset NODE_OPTIONS

echo -e "${GREEN}✓ Build successful${NC}"

# Verify build output
if [ ! -f "dist/index.js" ]; then
    echo -e "${RED}❌ Build output not found (dist/index.js missing)${NC}"
    exit 1
fi

# Test the server
echo ""
echo "🧪 Testing server..."
timeout 3 node dist/index.js > /dev/null 2>&1 &
SERVER_PID=$!
sleep 1

if ps -p $SERVER_PID > /dev/null 2>&1; then
    kill $SERVER_PID 2>/dev/null || true
    echo -e "${GREEN}✓ Server can start${NC}"
else
    echo -e "${RED}❌ Server failed to start${NC}"
    echo "Testing with verbose output..."
    node dist/index.js &
    sleep 2
    kill $! 2>/dev/null || true
fi

# Setup skill directory
echo ""
echo "📚 Setting up orchestration skill..."

# Determine skill directory based on OS
if [[ "$OSTYPE" == "msys" ]] || [[ "$OSTYPE" == "win32" ]]; then
    SKILL_DIR="$USERPROFILE/.claude/skills/aider-orchestration"
else
    SKILL_DIR="${HOME}/.claude/skills/aider-orchestration"
fi

mkdir -p "$SKILL_DIR"
cp ORCHESTRATION_SKILL.md "$SKILL_DIR/SKILL.md" 2>/dev/null || {
    echo -e "${YELLOW}⚠️  Could not copy skill file${NC}"
    echo "Manual step: Copy ORCHESTRATION_SKILL.md to $SKILL_DIR/SKILL.md"
}

if [ -f "$SKILL_DIR/SKILL.md" ]; then
    echo -e "${GREEN}✓ Skill installed to $SKILL_DIR${NC}"
else
    echo -e "${YELLOW}⚠️  Skill not installed, but continuing...${NC}"
fi

# Create MCP config suggestion
echo ""
echo "⚙️  Claude Code MCP Configuration"
echo "================================"
echo ""
echo "Add this MCP server to Claude Code:"
echo ""
echo -e "${YELLOW}claude mcp add aider-local '{${NC}"
echo -e "${YELLOW}  \"type\": \"stdio\",${NC}"
echo -e "${YELLOW}  \"command\": \"node\",${NC}"
echo -e "${YELLOW}  \"args\": [\"$(pwd)/dist/index.js\"],${NC}"
echo -e "${YELLOW}  \"env\": {${NC}"
echo -e "${YELLOW}    \"LM_STUDIO_URL\": \"${LM_STUDIO_URL}/v1\"${NC}"
echo -e "${YELLOW}  }${NC}"
echo -e "${YELLOW}}'${NC}"
echo ""

read -p "Add MCP server to Claude Code now? (y/n) " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
    if command -v claude &> /dev/null; then
        claude mcp add aider-local "{
  \"type\": \"stdio\",
  \"command\": \"node\",
  \"args\": [\"$(pwd)/dist/index.js\"],
  \"env\": {
    \"LM_STUDIO_URL\": \"${LM_STUDIO_URL}/v1\"
  }
}" && echo -e "${GREEN}✓ MCP server added to Claude Code${NC}" || {
            echo -e "${YELLOW}⚠️  Failed to add MCP server${NC}"
            echo "Add it manually using the command above"
        }
    else
        echo -e "${YELLOW}⚠️  Claude Code CLI not found${NC}"
        echo "Add the MCP server manually using the command above"
    fi
fi

# Final instructions
echo ""
echo "🎉 Setup Complete!"
echo "=================="
echo ""
echo "Next steps:"
echo "  1. Ensure LM Studio is running with qwen2.5-coder-7b-instruct"
echo "  2. Set context length in LM Studio to: 16186"
echo "  3. Start Claude Code: claude"
echo "  4. Try: 'Use aider_check_context to test the connection'"
echo ""
echo "Configuration:"
echo "  - Context length: 16186 tokens"
echo "  - Max files (simple edit): 3"
echo "  - Max files (refactor): 2"
echo "  - Safe token limit: 12186 (with buffer)"
echo ""
echo "Documentation:"
echo "  - README.md - Full setup guide"
echo "  - ORCHESTRATION_SKILL.md - When to use what"
echo "  - QUICK_REFERENCE.md - Cheat sheet"
echo ""
echo "Logs:"
echo "  - Enable: export AIDER_MCP_LOG=true"
echo "  - Location: ~/.aider-mcp-server.log"
echo ""
echo -e "${GREEN}Happy coding! 🚀${NC}"
