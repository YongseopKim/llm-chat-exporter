/** Standalone verifier and optional transcript joiner. Attachments stay separate. */
export const RESTORE_SCRIPT = String.raw`#!/usr/bin/env python3
import hashlib
import json
from pathlib import Path

root = Path(__file__).resolve().parent
manifest = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))
if manifest.get('format') != 'llm-chat-export-parts-v1':
    raise SystemExit('Unsupported export format')
if manifest.get('status') != 'complete':
    raise SystemExit('Export is incomplete. Retry the export in its original browser tab. Saved files remain available.')
rows = []
artifacts = 0
for unit in manifest['units']:
    pieces = []
    for part in unit['parts']:
        path = (root / part['path']).resolve()
        if not path.is_relative_to(root) or not part['saved']:
            raise SystemExit('Invalid or incomplete part: ' + part['path'])
        data = path.read_bytes()
        if len(data) != part['bytes'] or hashlib.sha256(data).hexdigest() != part['sha256']:
            raise SystemExit('Damaged file: ' + part['path'])
        if unit['kind'] == 'messages':
            if unit['fragmented']:
                envelope = json.loads(data)
                if envelope.get('format') != manifest['format'] or envelope.get('unit') != unit['id']:
                    raise SystemExit('Wrong part: ' + part['path'])
                pieces.append(envelope['text'])
            else:
                pieces.append(data.decode('utf-8'))
    if unit['kind'] == 'messages':
        records = [json.loads(line) for line in ''.join(pieces).splitlines()]
        messages = [r for r in records if 'role' in r]
        if len(messages) != unit['message_count'] or unit['message_start'] != len(rows) + 1:
            raise SystemExit('Message order or count mismatch')
        rows.extend(messages)
    else:
        artifacts += 1
if len(rows) != manifest['message_count'] or artifacts != manifest['artifact_count']:
    raise SystemExit('Message or attachment count mismatch')
meta = {'_meta': True, **manifest['metadata'], 'warnings': manifest['warnings'], 'attachments': manifest['attachments']}
(root / 'conversation.jsonl').write_text('\n'.join(json.dumps(r, ensure_ascii=False) for r in [meta] + rows) + '\n', encoding='utf-8')
(root / 'conversation.txt').write_text('\n\n'.join('===== %d %s =====\n\n%s' % (i, r['role'], r['content']) for i, r in enumerate(rows, 1)), encoding='utf-8')
print('Verified %d messages and %d attachment files. Wrote conversation.txt and conversation.jsonl.' % (len(rows), artifacts))
`;
