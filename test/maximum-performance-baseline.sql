-- Read-only performance baseline. Run on the intended project, never reset stats.
-- No application rows, user identifiers, credentials, raw query text or bind values.
-- Save outputs privately with UTC timestamp. Compare only matching query IDs and
-- reset epochs; pg_stat_statements provides aggregate means/maxima, not percentiles.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '8s';
SELECT now() AS captured_at, current_setting('server_version') AS server_version,
       current_setting('pg_stat_statements.track', true) AS track,
       stats_reset AS query_stats_reset, dealloc
FROM extensions.pg_stat_statements_info;
SELECT r.rolname, sum(s.calls) AS calls, sum(s.total_exec_time) AS total_exec_ms,
       max(s.max_exec_time) AS max_exec_ms
FROM extensions.pg_stat_statements s JOIN pg_roles r ON r.oid=s.userid
WHERE r.rolname IN ('authenticated','authenticator','anon','service_role')
GROUP BY r.rolname ORDER BY total_exec_ms DESC;
SELECT r.rolname, s.queryid::text AS queryid, s.calls, s.total_exec_time AS total_exec_ms,
       s.mean_exec_time AS mean_exec_ms, s.max_exec_time AS max_exec_ms,
       s.rows, s.shared_blks_hit, s.shared_blks_read, s.temp_blks_written
FROM extensions.pg_stat_statements s JOIN pg_roles r ON r.oid=s.userid
WHERE r.rolname IN ('authenticated','authenticator') ORDER BY s.total_exec_time DESC LIMIT 40;
SELECT schemaname,relname,n_live_tup,n_dead_tup,seq_scan,seq_tup_read,idx_scan,
       pg_total_relation_size(relid) AS bytes,last_autoanalyze,last_analyze
FROM pg_stat_user_tables WHERE schemaname IN ('public','fortuna_private')
ORDER BY seq_tup_read DESC LIMIT 40;
SELECT pubname,count(*) AS published_tables FROM pg_publication_tables GROUP BY pubname;
ROLLBACK;
