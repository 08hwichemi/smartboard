-- 🗓 교외체험학습 현황판(11/30 사용자: "3학년 담임들은 다 봐야 해"): 현황판을 쓰는 학년의 담임은 그 학년 다른 반 기록도 볼 수 있게(보기만).
-- 넣고 고치는 것은 그대로 자기 반 담임·관리자만(trip_can_edit 그대로).
create or replace function public.is_homeroom_of_grade(p_grade smallint)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from public.teachers where id = auth.uid() and role = '담임' and homeroom_grade = p_grade)
$$;

create or replace function public.trip_can_see(p_grade smallint, p_class smallint)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select public.is_admin() or public.is_homeroom_of(p_grade, p_class)
      or ((public.is_trip_viewer() or public.is_homeroom_of_grade(p_grade)) and p_grade = any(public.trip_grades()))
$$;
