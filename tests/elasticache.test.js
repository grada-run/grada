import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    findReplicationGroup,
    resolveReplicationGroupId,
} from '../src/utils/elasticache.js';

const { MockDescribeReplicationGroupsCommand } = vi.hoisted(() => {
    const cmd = () => vi.fn(function (input) { Object.assign(this, input); });
    return { MockDescribeReplicationGroupsCommand: cmd() };
});

vi.mock('@aws-sdk/client-elasticache', () => ({
    ElastiCacheClient: vi.fn(function () { this.send = vi.fn(); }),
    DescribeReplicationGroupsCommand: MockDescribeReplicationGroupsCommand,
    DeleteReplicationGroupCommand: vi.fn(function (input) { Object.assign(this, input); }),
}));

function mockClient(handler) {
    return { send: vi.fn(handler) };
}

describe('findReplicationGroup', () => {
    it('returns the group for an exact identifier match', async () => {
        const group = { ReplicationGroupId: 'ds-myapp-19dcf-redis', Status: 'available' };
        const client = mockClient(() => Promise.resolve({ ReplicationGroups: [group] }));
        await expect(findReplicationGroup(client, 'ds-myapp-19dcf-redis')).resolves.toBe(group);
        const input = client.send.mock.calls[0][0];
        expect(input.ReplicationGroupId).toBe('ds-myapp-19dcf-redis');
    });

    it('returns null when no groups are returned', async () => {
        const client = mockClient(() => Promise.resolve({ ReplicationGroups: [] }));
        await expect(findReplicationGroup(client, 'ds-myapp-19dcf-redis')).resolves.toBeNull();
    });

    it.each(['ReplicationGroupNotFoundFault', 'ReplicationGroupNotFound'])('returns null on %s', async (name) => {
        const err = new Error('missing');
        err.name = name;
        const client = mockClient(() => Promise.reject(err));
        await expect(findReplicationGroup(client, 'ds-myapp-19dcf-redis')).resolves.toBeNull();
    });

    it('rethrows unexpected errors', async () => {
        const err = new Error('boom');
        err.name = 'AccessDenied';
        const client = mockClient(() => Promise.reject(err));
        await expect(findReplicationGroup(client, 'ds-myapp-19dcf-redis')).rejects.toBe(err);
    });
});

describe('resolveReplicationGroupId', () => {
    let dirs = [];
    afterEach(() => {
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
        dirs = [];
    });

    function treeWith({ appName = 'myapp', suffix = '-abcdef' } = {}) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elasticache-id-'));
        dirs.push(dir);
        fs.mkdirSync(path.join(dir, 'terraform'), { recursive: true });
        fs.writeFileSync(
            path.join(dir, 'terraform', 'main.tf'),
            `locals {\n  app_name = "${appName}\${local.env_suffix}\${local.grada_resource_suffix}"\n  grada_resource_suffix = "${suffix}"\n}\n`
        );
        return dir;
    }

    // Live CI pins: these exact ids existed in us-east-2 (Dec 2026
    // tier-2 runs). The transform must rebuild them byte-identically —
    // a mismatch means destroy looks up the wrong group and no-ops.
    it.each([
        ['-985d28', 'ds-grada-0c0cb-redis'],
        ['-e079d8', 'ds-grada-62227-redis'],
    ])('rebuilds the live tier-2 id for suffix %s', (suffix, expected) => {
        const dir = treeWith({ appName: 'grada-e2e-t2', suffix });
        expect(resolveReplicationGroupId({}, dir)).toBe(expected);
    });

    it('renders the template transform for a plain project', () => {
        const dir = treeWith({ appName: 'myapp', suffix: '-abcdef' });
        expect(resolveReplicationGroupId({}, dir)).toBe('ds-myapp-19dcf-redis');
    });

    it('folds the workspace suffix into the app name', () => {
        const dir = treeWith({ appName: 'myapp', suffix: '' });
        expect(resolveReplicationGroupId({ projectName: 'myapp', workspace: 'pr-1' }, dir))
            .toBe('ds-myapp-59c19-redis');
    });

    it('sanitizes the stem and hashes the raw app name', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elasticache-id-'));
        dirs.push(dir);
        // Lowercased, invalid runs dashed, cut to 5, edge dashes
        // trimmed: 'my-ap'. The hash still covers 'My_App!'.
        expect(resolveReplicationGroupId({ projectName: 'My_App!' }, dir)).toBe('ds-my-ap-f8e7a-redis');
    });

    it('tolerates a fully-sanitized stem exactly like the template', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elasticache-id-'));
        dirs.push(dir);
        expect(resolveReplicationGroupId({ projectName: '!!!' }, dir)).toBe('ds--6dd07-redis');
    });

    it('survives synthetic fuzzer inputs', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elasticache-id-'));
        dirs.push(dir);
        for (const bad of [null, undefined, 'string', 42, true, { port: 'string' }]) {
            expect(resolveReplicationGroupId(bad, dir)).toBe(resolveReplicationGroupId({}, dir));
        }
        expect(resolveReplicationGroupId({ projectName: 'myapp' }, 42))
            .toBe(resolveReplicationGroupId({ projectName: 'myapp' }));
        expect(resolveReplicationGroupId({ projectName: 'myapp', cwd: 42 }, dir)).toBe('ds-myapp-8358a-redis');
    });
});
