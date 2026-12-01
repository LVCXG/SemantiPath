# Third-party components

SemantiPath source is licensed under MIT; see app/LICENSE.

The Windows distribution includes:

- **Node.js 24**, distributed under its included license and third-party notices at runtime/LICENSE.node.txt.
- **Microsoft .NET / Windows Desktop runtime**, MIT and accompanying third-party terms. Runtime license and notices are copied into licenses/dotnet.
- **@modelcontextprotocol/sdk** and its production dependency tree. Original license, notices and package metadata are preserved under app/node_modules.
- **jsonc-parser** from Microsoft, licensed under MIT, is bundled under app/node_modules with its license.
- **ResourceSeed.dll**, built from SemantiPath's own MIT-licensed source.

**Inno Setup** builds the installer and is not an installed runtime dependency. Its use terms apply to the build tool. Review the downloaded compiler's license before commercial distribution.

No cloud AI service, embedding model, or translation model is bundled.
