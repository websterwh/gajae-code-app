import fs, { promises as fsPromises } from 'fs';
import path from 'path';

import { WORKSPACES_ROOT, asyncHandler, validateWorkspacePath } from '@/shared/utils.js';

import { authenticateToken } from '../middleware/auth.js';
import { fileTreeRequest, getFileTree } from '../services/project-file-tree.js';

const expandWorkspacePath = (inputPath) => {
    if (!inputPath) return inputPath;
    if (inputPath === '~') {
        return WORKSPACES_ROOT;
    }
    if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
        return path.join(WORKSPACES_ROOT, inputPath.slice(2));
    }
    return inputPath;
};

// Case-insensitive subsequence match for a bare folder-name search; -1 means no
// match. Contiguous runs and word starts rank first, so the obvious folder wins
// over one that merely contains the letters far apart.
const fuzzyNameScore = (query, candidate) => {
    const needle = String(query || '').trim().toLowerCase();
    const haystack = String(candidate || '').toLowerCase();
    if (!needle) return 0;
    let score = 0;
    let cursor = 0;
    let previous = -1;
    for (const character of needle) {
        const found = haystack.indexOf(character, cursor);
        if (found === -1) return -1;
        score += found === previous + 1 ? 3 : 1;
        if (found === 0 || /[\s._/-]/.test(haystack.charAt(found - 1))) score += 2;
        previous = found;
        cursor = found + 1;
    }
    return score;
};

export function registerWorkspaceFolderRoutes(app) {
    // Browse filesystem endpoint for project suggestions - uses existing getFileTree
    app.get('/api/browse-filesystem', authenticateToken, asyncHandler(async (req, res) => {
        const listing = fileTreeRequest(req, res);
        try {
            const { path: dirPath } = req.query;
            const searchQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';

            console.log('[API] Browse filesystem request for path:', dirPath);
            console.log('[API] WORKSPACES_ROOT is:', WORKSPACES_ROOT);
            // Default to home directory if no path provided
            const defaultRoot = WORKSPACES_ROOT;
            let targetPath = dirPath ? expandWorkspacePath(dirPath) : defaultRoot;

            // Resolve and normalize the path
            targetPath = path.resolve(targetPath);

            // Any directory may be browsed, as it could be opened from the GJC CLI;
            // this only resolves it to its canonical path.
            const validation = await validateWorkspacePath(targetPath);
            if (!validation.valid) {
                return res.status(403).json({ error: validation.error });
            }
            const resolvedPath = validation.resolvedPath || targetPath;

            // Security check - ensure path is accessible
            try {
                await fs.promises.access(resolvedPath);
                const stats = await fs.promises.stat(resolvedPath);

                if (!stats.isDirectory()) {
                    return res.status(400).json({ error: 'Path is not a directory' });
                }
            } catch (err) {
                return res.status(404).json({ error: 'Directory not accessible' });
            }

            // A bare folder name is a search, not a path: walk a bounded subtree
            // and rank directory names fuzzily, so "myproj" finds the folder without
            // its parents being typed first. Depth and result count are capped so a
            // keystroke cannot turn into a full-disk walk.
            if (searchQuery) {
                const deep = await getFileTree(resolvedPath, {
                    maxDepth: 3, directoriesOnly: true, signal: listing.signal, withMetadata: false
                });
                const matches = deep
                    .filter(item => item.type === 'directory' && !item.name.startsWith('.'))
                    .map(item => ({ path: item.path, name: item.name, type: 'directory', score: fuzzyNameScore(searchQuery, item.name) }))
                    .filter(item => item.score >= 0)
                    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
                    .slice(0, 40)
                    .map(({ score, ...entry }) => entry);
                if (listing.signal.aborted) return;
                return res.json({ path: resolvedPath, suggestions: matches });
            }

            // Suggestions need immediate directories only, never their contents.
            // Hidden folders stay in the payload: the folder browser owns a
            // show-hidden toggle, and sorts them after the visible ones below.
            // Suggestions use only the path and name, so this listing skips the
            // per-entry stat that typing in the path field would otherwise pay.
            const fileTree = await getFileTree(resolvedPath, { maxDepth: 0, directoriesOnly: true, signal: listing.signal, withMetadata: false });

            // Filter only directories and format for suggestions
            const directories = fileTree
                .filter(item => item.type === 'directory')
                .map(item => ({
                    path: item.path,
                    name: item.name,
                    type: 'directory'
                }))
                .sort((a, b) => {
                    const aHidden = a.name.startsWith('.');
                    const bHidden = b.name.startsWith('.');
                    if (aHidden && !bHidden) return 1;
                    if (!aHidden && bHidden) return -1;
                    return a.name.localeCompare(b.name);
                });

            // Add common directories if browsing home directory
            const suggestions = [];
            let resolvedWorkspaceRoot = defaultRoot;
            try {
                resolvedWorkspaceRoot = await fsPromises.realpath(defaultRoot);
            } catch (error) {
                // Use default root as-is if realpath fails
            }
            if (resolvedPath === resolvedWorkspaceRoot) {
                const commonDirs = ['Desktop', 'Documents', 'Projects', 'Development', 'Dev', 'Code', 'workspace'];
                const existingCommon = directories.filter(dir => commonDirs.includes(dir.name));
                const otherDirs = directories.filter(dir => !commonDirs.includes(dir.name));

                suggestions.push(...existingCommon, ...otherDirs);
            } else {
                suggestions.push(...directories);
            }

            res.json({
                path: resolvedPath,
                suggestions: suggestions
            });

        } catch (error) {
            if (listing.signal.aborted) return;
            console.error('Error browsing filesystem:', error);
            res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Failed to browse filesystem', code: error.code });
        } finally {
            listing.dispose();
        }
    }));

    app.post('/api/create-folder', authenticateToken, asyncHandler(async (req, res) => {
        try {
            const { path: folderPath } = req.body;
            if (!folderPath) {
                return res.status(400).json({ error: 'Path is required' });
            }
            const expandedPath = expandWorkspacePath(folderPath);
            const resolvedInput = path.resolve(expandedPath);
            const validation = await validateWorkspacePath(resolvedInput);
            if (!validation.valid) {
                return res.status(403).json({ error: validation.error });
            }
            const targetPath = validation.resolvedPath || resolvedInput;
            const parentDir = path.dirname(targetPath);
            try {
                await fs.promises.access(parentDir);
            } catch (err) {
                return res.status(404).json({ error: 'Parent directory does not exist' });
            }
            try {
                await fs.promises.access(targetPath);
                return res.status(409).json({ error: 'Folder already exists' });
            } catch (err) {
                // Folder doesn't exist, which is what we want
            }
            try {
                await fs.promises.mkdir(targetPath, { recursive: false });
                res.json({ success: true, path: targetPath });
            } catch (mkdirError) {
                if (mkdirError.code === 'EEXIST') {
                    return res.status(409).json({ error: 'Folder already exists' });
                }
                throw mkdirError;
            }
        } catch (error) {
            console.error('Error creating folder:', error);
            res.status(500).json({ error: 'Failed to create folder' });
        }
    }));
}
