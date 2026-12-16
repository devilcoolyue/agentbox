package store

import "context"

type UsageBucket struct {
	Key          string `json:"key"`
	Turns        int64  `json:"turns"`
	Input        int64  `json:"input_tokens"`
	Output       int64  `json:"output_tokens"`
	CacheRead    int64  `json:"cache_read_tokens"`
	CacheWrite   int64  `json:"cache_write_tokens"`
	CostMicroUSD int64  `json:"cost_micro_usd"`
}

type UsageReport struct {
	Total     UsageBucket   `json:"total"`
	ByUser    []UsageBucket `json:"by_user"`
	ByModel   []UsageBucket `json:"by_model"`
	Rows      int64         `json:"rows"`
	Truncated bool          `json:"truncated"`
}

// UsageReport aggregates the entire filter in one SQLite snapshot. Keep the
// legacy turn count per user (including empty turn IDs), not per model.
func (s *Store) UsageReport(ctx context.Context, f UsageFilter) (UsageReport, error) {
	out := UsageReport{ByUser: []UsageBucket{}, ByModel: []UsageBucket{}}
	where, args := f.where()
	rows, err := s.db.QueryContext(ctx, `WITH filtered AS (
 SELECT user,turn_id,CASE WHEN model='' THEN agent||'(默认模型)' ELSE model END AS label,
 input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_micro_usd
 FROM usage_events`+where+`)
 SELECT 0 AS dimension,user AS name,COUNT(*),COUNT(DISTINCT turn_id),
 SUM(input_tokens),SUM(output_tokens),SUM(cache_read_tokens),SUM(cache_write_tokens),SUM(cost_micro_usd) AS cost
 FROM filtered GROUP BY user
 UNION ALL
 SELECT 1,label,COUNT(*),0,
 SUM(input_tokens),SUM(output_tokens),SUM(cache_read_tokens),SUM(cache_write_tokens),SUM(cost_micro_usd)
 FROM filtered GROUP BY label
 ORDER BY dimension,cost DESC,name`, args...)
	if err != nil {
		return UsageReport{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var dimension int
		var n int64
		var b UsageBucket
		if err := rows.Scan(&dimension, &b.Key, &n, &b.Turns, &b.Input, &b.Output, &b.CacheRead, &b.CacheWrite, &b.CostMicroUSD); err != nil {
			return UsageReport{}, err
		}
		if dimension == 1 {
			out.ByModel = append(out.ByModel, b)
			continue
		}
		out.ByUser = append(out.ByUser, b)
		out.Rows += n
		out.Total.Turns += b.Turns
		out.Total.Input += b.Input
		out.Total.Output += b.Output
		out.Total.CacheRead += b.CacheRead
		out.Total.CacheWrite += b.CacheWrite
		out.Total.CostMicroUSD += b.CostMicroUSD
	}
	return out, rows.Err()
}
