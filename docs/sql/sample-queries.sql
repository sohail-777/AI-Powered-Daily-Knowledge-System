-- Sample queries for the Daily Knowledge schema. Run them with:
--   psql "$DATABASE_URL" -v ws="'<workspace uuid>'" -v day="'2026-11-24'" -f docs/sql/sample-queries.sql
-- Find your workspace id with:  SELECT id FROM workspaces;   (psql variables :ws, :day, :cursor, :dev are set below if absent)

\if :{?ws} \else \set ws '(SELECT id FROM workspaces LIMIT 1)' \endif
\if :{?day} \else \set day '(SELECT max(note_date) FROM daily_notes WHERE version > 0)' \endif
\if :{?cursor} \else \set cursor 0 \endif

\echo '--- Q1: render one page as an indented outline (adjacency list + fractional position, byte-wise order)'
WITH RECURSIVE tree AS (
  SELECT n.id, n.content, n.node_type, n.done, 0 AS depth,
         ARRAY[(n.position COLLATE "C") || n.id::text] AS path
    FROM nodes n JOIN daily_notes d ON d.id = n.daily_note_id
   WHERE n.workspace_id = :ws AND d.note_date = :day AND n.parent_id IS NULL AND n.deleted_at IS NULL
  UNION ALL
  SELECT c.id, c.content, c.node_type, c.done, t.depth + 1,
         t.path || ((c.position COLLATE "C") || c.id::text)
    FROM nodes c JOIN tree t ON c.parent_id = t.id
   WHERE c.deleted_at IS NULL
)
SELECT repeat('    ', depth) || CASE WHEN node_type = 'task' THEN '[' || CASE WHEN done THEN 'x' ELSE ' ' END || '] ' ELSE '' END || content AS outline
  FROM tree ORDER BY path COLLATE "C";

\echo '--- Q2: sync pull: everything that changed after a cursor (tombstones included), oldest first'
SELECT id, version, (deleted_at IS NOT NULL) AS deleted, left(content, 40) AS content
  FROM nodes WHERE workspace_id = :ws AND version > :cursor ORDER BY version LIMIT 20;

\echo '--- Q3: keyword + type + tag + date range (what GET /api/search runs)'
SELECT d.note_date, n.node_type, left(n.content, 50) AS content
  FROM nodes n JOIN daily_notes d ON d.id = n.daily_note_id
 WHERE n.workspace_id = :ws AND n.deleted_at IS NULL
   AND n.content ILIKE '%postgres%' AND n.node_type IN ('task', 'decision')
   AND EXISTS (SELECT 1 FROM node_tags nt JOIN tags t ON t.id = nt.tag_id WHERE nt.node_id = n.id AND lower(t.name) = 'engineering')
   AND d.note_date BETWEEN '2026-01-01' AND '2027-12-31'
 ORDER BY d.note_date DESC;

\echo '--- Q4: open tasks per tag (usage counts)'
SELECT t.name, count(*) FILTER (WHERE n.node_type = 'task' AND NOT n.done) AS open_tasks, count(*) AS bullets
  FROM tags t JOIN node_tags nt ON nt.tag_id = t.id JOIN nodes n ON n.id = nt.node_id AND n.deleted_at IS NULL
 WHERE t.workspace_id = :ws GROUP BY t.name ORDER BY bullets DESC;

\echo '--- Q5: AI provenance: which bullets came from which AI request, with the exact input that was sent'
SELECT n.content AS applied_bullet, o.kind, j.provider, j.status, left(j.input_text, 40) AS input_sent, o.applied_at IS NOT NULL AS applied
  FROM nodes n JOIN ai_outputs o ON o.id = n.source_ai_output_id JOIN ai_jobs j ON j.id = o.job_id
 WHERE n.workspace_id = :ws;

\echo '--- Q6: AI health: outcomes and latency per provider'
SELECT provider, status, count(*) AS requests, round(avg(latency_ms)) AS avg_ms FROM ai_jobs WHERE workspace_id = :ws GROUP BY provider, status;

\echo '--- Q7: sync audit: what each device sent, and how the server decided'
SELECT dv.label, s.op_type, s.status, count(*) FROM sync_operations s JOIN devices dv ON dv.id = s.device_id
 WHERE s.workspace_id = :ws GROUP BY dv.label, s.op_type, s.status ORDER BY 1, 2, 3;

\echo '--- Q8: unresolved conflicts waiting to be delivered to a device'
SELECT kind, field, loser_device_id, left(loser_value::text, 40) AS loser_value, change_seq FROM sync_conflicts WHERE workspace_id = :ws ORDER BY change_seq;

\echo '--- Q9: soft-deleted subtree of a bullet (tombstones kept so deletes can sync)'
SELECT id, left(content, 30) AS content, deleted_at FROM nodes WHERE workspace_id = :ws AND deleted_at IS NOT NULL ORDER BY version LIMIT 10;
