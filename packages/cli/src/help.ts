import { DesignCanvasError } from '@designcanvas/core';
import { commands } from './commands/index.js';

const executable = 'designcanvas-cli';
const taskUuid = '01234567-89ab-4cde-8123-456789abcdef';
const publicCommands = [...Object.keys(commands).filter(command => command !== 'project ensure'), 'draw stream', 'draw generate'];
const options = [
  '  -h, --help            Show help for a command.',
  '  --project <directory> Use this project. Defaults to the current directory.',
  '  --task <id>           Select a task by full UUID. open also accepts a unique prefix.',
  '  --input <file|->      Read a schemaVersion 1 JSON object from a file or stdin.',
  '  --json                Write one JSON response to stdout.',
];
const overviewExamples = [
  `${executable} task list`,
  `${executable} open 77f0f57c`,
  `${executable} open --help`,
  `${executable} help export pdf`,
];
const helpByCommand = new Map<string, { usage?: string; description: string; examples: readonly string[] }>([
  ['task', {
    description: 'Manage design tasks. Use task list to find an ID.',
    examples: [`${executable} task list`, `${executable} task show --task ${taskUuid} --json`],
  }],
  ['task list', {
    description: 'List design tasks and their current canvas versions. Copy a short ID from the table to open a task.',
    examples: [`${executable} task list`, `${executable} task list --json --project "/path/to/project"`],
  }],
  ['open', {
    usage: 'open [<task-id> | --task <task-id>] [options]',
    description: 'Open a saved task in Studio. Local Skill and interactive sessions use the default macOS browser when no workspace browser is selected. Use {"schemaVersion":1,"browser":"system"} with --input - to select it explicitly. Copy a unique prefix of at least 8 characters from task list or supply a full UUID. With no task ID, an interactive terminal offers a task picker if there are multiple saved tasks. JSON and noninteractive use require a task ID.',
    examples: [`${executable} open 77f0f57c`, `${executable} open --task 77f0f57c --project "/path/to/project"`, `${executable} open --task ${taskUuid} --json`],
  }],
  ['comments list', {
    description: 'Read all comments. Use --json for bodies and anchorStates. openIds and openCount cover every Open comment in the task, including targets that need review.',
    examples: [`${executable} comments list --task ${taskUuid} --json`],
  }],
  ['comments resolve', {
    description: 'Resolve verified commentIds at the current comments revision. The result includes task-wide openIds and openCount. Re-run comments list to check remaining work.',
    examples: [`${executable} comments resolve --task ${taskUuid} --input - --json`],
  }],
  ['draw generate', {
    usage: 'draw generate --task <task-uuid> --input - --json',
    description: 'Use one additional local Codex model turn to draw elements progressively on an open board. Requires a prompt and browser. Optionally supply templates, planned regions and expectedCount.',
    examples: [JSON.stringify({ schemaVersion: 1, artboardId: taskUuid, baseTaskRevision: 2, browser: 'orca', prompt: 'Draw three 120px-wide labels in the footer.', expectedCount: 3 })],
  }],
  ['draw stream', {
    usage: 'draw stream --task <task-uuid> --input <header-file|-> --json',
    description: 'Start immediately with artboardId, or create the next board with variantId and artboard (HTML input). For existing boards use mode "edit" with {edit:{nodeId,text,style}}, {edit:{nodeId,html}} or {edit:{nodeId,remove:true}} records. Use mode "redesign" to replace board contents progressively with HTML blocks. Include optional regions in drawing order, each with x, y, width, height and blocks (default 1) in artboard pixels. Supply this header by file or as the first stdin line. Stream one JSON line per component on stdin, then explicitly finish or cancel.',
    examples: ['{"schemaVersion":1,"artboardId":"'+taskUuid+'","baseTaskRevision":3}', '{"html":"<div>Hello</div>"}', '{"finish":true}'],
  }],
  ['feedback show', {
    usage: 'feedback show [--task <task-uuid>] --input <file|-> --json [options]',
    description: 'Read a historical Studio feedback batch using the task and batch IDs from the original request.',
    examples: [
      `printf '%s\\n' '${JSON.stringify({ schemaVersion: 1, taskId: taskUuid, batchId: '01234567-89ab-4cde-8123-456789abcdea' })}' |`,
      `  ${executable} feedback show --input - --json`,
    ],
  }],
  ['export', {
    description: 'Export artboards to PNG or PDF. Each format has an input example in its own help.',
    examples: [`${executable} export png --help`, `${executable} export pdf --help`],
  }],
  ...(['png', 'pdf'] as const).map(format => [`export ${format}`, {
    usage: `export ${format} [--task <task-uuid>] --input <file|-> [options]`,
    description: 'Provide an absolute outputDirectory in the JSON input. Use a full task UUID in --task or in the JSON taskId field.',
    examples: [
      `printf '%s\\n' '${JSON.stringify({ schemaVersion: 1, outputDirectory: '/absolute/output', ...(format === 'png' ? { scale: 2 } : { pdfLayout: 'canvas' }) })}' |`,
      `  ${executable} export ${format} --task ${taskUuid} --input - --json`,
    ],
  }] as const),
]);

export function commandHelp(topic: string): string {
  const detail = helpByCommand.get(topic);
  const subcommands = publicCommands.filter(command => command.startsWith(`${topic} `));
  const isCommand = publicCommands.includes(topic);
  if (topic && !isCommand && !subcommands.length) throw new DesignCanvasError('UNKNOWN_COMMAND', 'Unknown DesignCanvas command. Run designcanvas-cli --help for available commands.');

  const synopsis = detail?.usage ?? (topic ? `${topic}${isCommand ? '' : ' <subcommand>'} [options]` : '<command> [options]');
  const lines = ['Usage', `  ${executable} ${synopsis}`];
  if (!topic) {
    const groups = [...new Set(publicCommands.map(command => command.split(' ')[0]!))].sort();
    lines.push(`  ${executable} help [command]`, '', 'Commands');
    for (const group of groups) {
      const children = publicCommands.filter(command => command.startsWith(`${group} `)).map(command => command.slice(group.length + 1));
      lines.push(`  ${group}${children.length ? ` ${children.join(' | ')}` : ''}`);
    }
  } else {
    if (detail) lines.push('', detail.description);
    if (subcommands.length) lines.push('', 'Subcommands', ...subcommands.map(command => `  ${command}`));
  }
  lines.push('', 'Options', ...options);
  const examples = topic ? detail?.examples : overviewExamples;
  if (examples) lines.push('', 'Examples', ...examples.map(example => `  ${example}`), '', 'Use the task IDs and paths from your project.');
  return `${lines.join('\n')}\n`;
}
