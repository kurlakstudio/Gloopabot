import type { APIRoute, GetStaticPaths } from 'astro';
import { loadReports, reportPage, type Report } from '../../../../lib/reports';
import { SITE_NAME } from '../../../../config';

// /en/alpha/2026-12-17/ — английский перевод отчёта (docs/reports/en); перевода нет — страницы нет
export const getStaticPaths: GetStaticPaths = () =>
    loadReports('en').filter(r => r.lang === 'en').map(r => ({ params: { date: r.date }, props: { report: r } }));

export const GET: APIRoute = ({ props, site }) =>
    new Response(reportPage(props.report as Report, String(site), SITE_NAME), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
