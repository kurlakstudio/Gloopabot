import type { APIRoute, GetStaticPaths } from 'astro';
import { loadReports, reportPage, type Report } from '../../../lib/reports';
import { SITE_NAME } from '../../../config';

// /alpha/2026-12-17/ — отчёт альфы (свой стиль и шрифты внутри файла) + мета для поиска и ссылка на главную
export const getStaticPaths: GetStaticPaths = () =>
    loadReports().map(r => ({ params: { date: r.date }, props: { report: r } }));

export const GET: APIRoute = ({ props, site }) =>
    new Response(reportPage(props.report as Report, String(site), SITE_NAME), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
