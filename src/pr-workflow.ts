import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { splitCommand } from './text-tokens.js';

const execFileAsync = promisify(execFile);

function getArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function runCmd(bin: string, binArgs: string[], cwd: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(bin, binArgs, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return [stdout.trim(), stderr.trim()].filter(Boolean).join('\n');
}

function parseGitHubRepo(remoteUrl: string): { owner: string; repo: string } | null {
  const marker = 'github.com';
  const idx = remoteUrl.toLowerCase().indexOf(marker);
  if (idx === -1) return null;
  let rest = remoteUrl.slice(idx + marker.length);
  if (rest.startsWith(':') || rest.startsWith('/')) rest = rest.slice(1);
  else return null;
  if (rest.toLowerCase().endsWith('.git')) rest = rest.slice(0, -4);
  const parts = rest.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (repo.includes('.')) return null;
  return { owner, repo };
}

async function openGitHubPullRequest(params: {
  owner: string;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
  token: string;
}): Promise<string> {
  const res = await fetch(`https://api.github.com/repos/${params.owner}/${params.repo}/pulls`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: params.title,
      head: params.head,
      base: params.base,
      body: params.body,
    }),
  });

  const data = (await res.json()) as { html_url?: string; message?: string; errors?: unknown };
  if (!res.ok || !data.html_url) {
    throw new Error(`GitHub API (${res.status}): ${data.message ?? JSON.stringify(data.errors ?? data)}`);
  }
  return data.html_url;
}

async function main() {
  const args = process.argv.slice(2);
  const repoDir = getArg(args, '--repo-dir');
  const branch = getArg(args, '--branch');
  const title = getArg(args, '--title');
  const body =
    getArg(args, '--body') ??
    'Refatoração validada localmente via SignalLedger. Aguardando checks do CI e merge humano.';
  const testCmd = getArg(args, '--cmd') ?? 'cargo test';
  const baseBranch = getArg(args, '--base') ?? 'main';

  if (!repoDir || !branch || !title) {
    console.error(
      'Uso: npm run pr:prepare -- --repo-dir /caminho/repo --branch fix/nome-branch --title "Titulo do PR" [--cmd "cargo test"] [--base main] [--body "Descricao"]'
    );
    process.exitCode = 1;
    return;
  }

  const status = await runCmd('git', ['status', '--porcelain'], repoDir);
  if (!status) {
    console.error('Nenhuma alteração pendente no repositório alvo. Aplique a refatoração antes de preparar o branch/PR.');
    process.exitCode = 1;
    return;
  }

  const testParts = splitCommand(testCmd);
  const [testBin, ...testArgs] = testParts;
  console.log(`1/4 Executando verificação real (${testCmd}) em ${repoDir}...`);
  await runCmd(testBin, testArgs, repoDir);

  console.log(`2/4 Criando branch ${branch}...`);
  await runCmd('git', ['checkout', '-B', branch], repoDir);

  console.log('3/4 Registrando commit das alterações verificadas...');
  await runCmd('git', ['add', '-A'], repoDir);
  await runCmd('git', ['commit', '-m', title], repoDir);

  console.log(`4/4 Enviando branch ${branch} para origin...`);
  await runCmd('git', ['push', '-u', 'origin', branch], repoDir);

  const remoteUrl = await runCmd('git', ['remote', 'get-url', 'origin'], repoDir);
  const repoInfo = parseGitHubRepo(remoteUrl);
  const token = process.env.GITHUB_TOKEN;

  if (!repoInfo || !token) {
    console.warn('Branch enviado para origin. Defina GITHUB_TOKEN no .env para abrir o PR automaticamente via API.');
    return;
  }

  const prUrl = await openGitHubPullRequest({
    owner: repoInfo.owner,
    repo: repoInfo.repo,
    head: branch,
    base: baseBranch,
    title,
    body,
    token,
  });

  console.log(`PR criado com sucesso (aguardando CI verde e merge humano): ${prUrl}`);
}

main().catch((err) => {
  console.error('Erro em pr-workflow:', err);
  process.exit(1);
});
