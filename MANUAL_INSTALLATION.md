# Manual Installation (When Setup Script Fails)

## Problem: Node.js Out of Memory During Build

This happens when TypeScript compilation uses too much RAM. Here are solutions:

---

## Solution 1: Increase Node.js Memory (Recommended)

### Step 1: Install Dependencies
```bash
cd aider-local-mcp-server
npm install --legacy-peer-deps
```

### Step 2: Build with Increased Memory
```bash
# Set Node.js heap size to 4GB
export NODE_OPTIONS="--max-old-space-size=4096"

# Build
npm run build

# If still fails, try 8GB
export NODE_OPTIONS="--max-old-space-size=8192"
npm run build
```

### Step 3: Verify Build
```bash
# Should exist after build
ls dist/index.js
```

If this works, skip to "Final Steps" below.

---

## Solution 2: Build File-by-File (If Solution 1 Fails)

### Step 1: Install Dependencies
```bash
npm install --legacy-peer-deps
```

### Step 2: Create dist Directory
```bash
mkdir -p dist/services dist/utils
```

### Step 3: Compile Each File Separately
```bash
# Compile with increased memory, one file at a time
export NODE_OPTIONS="--max-old-space-size=4096"

npx tsc src/utils/logger.ts --outDir dist --module ES2022 --target ES2022 --moduleResolution node
npx tsc src/services/token-counter.ts --outDir dist --module ES2022 --target ES2022 --moduleResolution node
npx tsc src/services/context-manager.ts --outDir dist --module ES2022 --target ES2022 --moduleResolution node
npx tsc src/services/aider-service.ts --outDir dist --module ES2022 --target ES2022 --moduleResolution node
npx tsc src/index.ts --outDir dist --module ES2022 --target ES2022 --moduleResolution node
```

### Step 4: Verify
```bash
ls dist/
# Should see: index.js, services/, utils/
```

---

## Solution 3: Skip TypeScript, Use JavaScript Directly

If TypeScript won't compile at all, I can provide pure JavaScript versions.

### Create JavaScript Files Manually

**Create: dist/utils/logger.js**
```javascript
// See JAVASCRIPT_VERSION.md for the complete JS code
```

I'll create a complete JavaScript version in a separate file below.

---

## Solution 4: Use a Lighter tsconfig.json

### Edit tsconfig.json

Replace contents with:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "lib": ["ES2022"],
    "moduleResolution": "node",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": false,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": false,
    "resolveJsonModule": true,
    "declaration": false,
    "declarationMap": false,
    "sourceMap": false,
    "incremental": false,
    "noUnusedLocals": false,
    "noUnusedParameters": false,
    "noImplicitReturns": false,
    "allowSyntheticDefaultImports": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

Then try building again:
```bash
export NODE_OPTIONS="--max-old-space-size=4096"
npm run build
```

---

## Final Steps (After Successful Build)

### 1. Test the Server
```bash
node dist/index.js
# Should print: "Aider Local MCP Server started"
# Press Ctrl+C to stop
```

### 2. Copy Orchestration Skill
```bash
# Linux/Mac
mkdir -p ~/.claude/skills/aider-orchestration
cp ORCHESTRATION_SKILL.md ~/.claude/skills/aider-orchestration/SKILL.md

# Windows
mkdir %USERPROFILE%\.claude\skills\aider-orchestration
copy ORCHESTRATION_SKILL.md %USERPROFILE%\.claude\skills\aider-orchestration\SKILL.md
```

### 3. Add to Claude Code
```bash
# Get current directory path
pwd  # Copy this path

# Add MCP server (replace /path/to with actual path from pwd)
claude mcp add aider-local '{
  "type": "stdio",
  "command": "node",
  "args": ["/path/to/aider-local-mcp-server/dist/index.js"],
  "env": {
    "LM_STUDIO_URL": "http://localhost:1234/v1"
  }
}'
```

### 4. Verify Registration
```bash
claude mcp list
# Should show "aider-local"
```

### 5. Test in Claude Code
```bash
claude

# In Claude, try:
> Use aider_check_context to test the connection

# If it responds with tool output, it's working!
```

---

## System Requirements Note

If you keep getting out of memory errors:

### Check Available RAM
```bash
# Linux
free -h

# Mac
vm_stat

# Windows
wmic OS get FreePhysicalMemory
```

**Minimum**: 8GB system RAM  
**Recommended**: 16GB system RAM

If you have less than 8GB RAM, you'll need to:
1. Close other applications
2. Use Solution 3 (JavaScript version)
3. Or compile on a different machine and copy the `dist/` folder

---

## Alternative: Pre-Compiled Version

If nothing works, I can provide a pre-compiled `dist/` folder.

Create an issue or ask for the JavaScript version, and I'll generate it for you.

---

## Quick Troubleshooting

### Error: "Cannot find module @modelcontextprotocol/sdk"
```bash
npm install --legacy-peer-deps
```

### Error: "EACCES: permission denied"
```bash
# Don't use sudo with npm!
# Instead, fix npm permissions:
mkdir ~/.npm-global
npm config set prefix '~/.npm-global'
export PATH=~/.npm-global/bin:$PATH
```

### Error: "tsc: command not found"
```bash
npm install --save-dev typescript
npx tsc --version
```

### Build succeeds but dist/ is empty
```bash
# Check tsconfig.json has correct paths
cat tsconfig.json | grep outDir
# Should show: "outDir": "./dist"

# Try building with explicit config
npx tsc --project tsconfig.json
```

---

## Still Stuck?

1. Check you're in the `aider-local-mcp-server` directory
2. Delete `node_modules` and try again:
   ```bash
   rm -rf node_modules package-lock.json dist
   npm install --legacy-peer-deps
   export NODE_OPTIONS="--max-old-space-size=4096"
   npm run build
   ```
3. Try on a different machine with more RAM
4. Ask for the pre-compiled JavaScript version

---

## Success Checklist

After manual installation:

- [ ] `dist/index.js` exists
- [ ] `node dist/index.js` starts without errors
- [ ] Skill copied to `~/.claude/skills/aider-orchestration/`
- [ ] MCP server added: `claude mcp list` shows "aider-local"
- [ ] LM Studio running with Qwen model loaded
- [ ] Test in Claude Code works

Once all checked, you're ready to use it! 🎉
