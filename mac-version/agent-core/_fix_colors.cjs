const fs = require('fs');
const path = 'C:/Users/<user>/Desktop/ground/index.html';
let content = fs.readFileSync(path, 'utf8');

content = content.replace(
    '        .inline-code {\n            background: #2a0f0f;\n            padding: 2px 8px;\n            border-radius: 4px;\n            font-family: \'JetBrains Mono\', \'Fira Code\', \'Consolas\', monospace;\n            font-size: 13px;\n            color: #f0d0d0;\n        }',
    '        .inline-code {\n            background: #0a2525;\n            padding: 2px 8px;\n            border-radius: 4px;\n            font-family: \'JetBrains Mono\', \'Fira Code\', \'Consolas\', monospace;\n            font-size: 13px;\n            color: #d0f0f0;\n        }'
);

content = content.replace(
    '        .note {\n            color: #e0a0a0;\n            font-size: 13px;\n            margin-top: 8px;\n            padding: 8px 12px;\n            background: #2a0f0f;\n            border-radius: 8px;\n            border: 1px solid #6b2a2a;\n        }',
    '        .note {\n            color: #80cbc4;\n            font-size: 13px;\n            margin-top: 8px;\n            padding: 8px 12px;\n            background: #0a2525;\n            border-radius: 8px;\n            border: 1px solid #1a6b6b;\n        }'
);

fs.writeFileSync(path, content, 'utf8');
console.log('Done! Replaced', content.includes('#2a0f0f') ? 'FAILED - still has old colors' : 'SUCCESS');
