import { createHash } from 'crypto';
import { DescribeReplicationGroupsCommand } from '@aws-sdk/client-elasticache';
import { resolveProjectName, resolveWorkspaceSuffix, readResourceSuffix } from './resolvers.js';
import { normalizeOptions } from './args.js';

// Error names the ElastiCache API returns for a missing replication
// group across SDK shapes.
const NOT_FOUND_NAMES = new Set(['ReplicationGroupNotFoundFault', 'ReplicationGroupNotFound']);

// Replication group id for the current project/workspace, rebuilt
// byte-identically from the db:redis template
// (`ds-<5-char stem>-<md5(app_name)[0:5]>-redis`): the stem is the
// lowercased app name with invalid runs dashed, cut to 5 chars with
// cut-point hyphens trimmed; the hash input stays the raw app name.
// Pinned against live CI ids (ds-grada-0c0cb-redis,
// ds-grada-62227-redis) in elasticache.test.js — both sides must stay
// in sync, and a mismatch fails safe (describe misses, terraform
// destroy reports the authoritative outcome as before).
export function resolveReplicationGroupId(options = {}, cwd = process.cwd()) {
    const opts = normalizeOptions(options);
    const appName = `${resolveProjectName(opts, cwd)}${resolveWorkspaceSuffix(opts, cwd)}${readResourceSuffix(cwd)}`;
    const stem = appName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 5).replace(/^-+|-+$/g, '');
    return `ds-${stem}-${createHash('md5').update(appName, 'utf8').digest('hex').slice(0, 5)}-redis`;
}

// Shared ElastiCache replication-group lookup: exact identifier match,
// `null` when nothing is provisioned under it, unexpected errors
// rethrown. Returns the raw group record (Status, ARN, ...).
export async function findReplicationGroup(elasticacheClient, replicationGroupId) {
    try {
        const resp = await elasticacheClient.send(
            new DescribeReplicationGroupsCommand({ ReplicationGroupId: replicationGroupId })
        );
        return (resp.ReplicationGroups || [])[0] || null;
    } catch (error) {
        if (error && NOT_FOUND_NAMES.has(error.name)) return null;
        throw error;
    }
}
