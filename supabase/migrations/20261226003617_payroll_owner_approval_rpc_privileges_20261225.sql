-- Close default PUBLIC execution on the owner-gated economic payroll RPCs.
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_preview(uuid,numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_approve(uuid,numeric,text,numeric,numeric,numeric,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_preview(uuid,numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_approve(uuid,numeric,text,numeric,numeric,numeric,date) TO authenticated;
