import {
  generateGroqJson,
  requireAdmin,
  sendApiError,
  setApiHeaders,
  isArabicGradeTwoSubject,
  loadArabicCurriculumReferences,
} from "../../lib/ai-server.js";

const TYPES = new Set(["mcq", "true_false", "short_answer", "essay"]);
const DIFFICULTIES = new Set(["easy", "medium", "hard", "mixed"]);

function text(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function normalizeQuestion(item, index) {
  const questionType = TYPES.has(item?.question_type) ? item.question_type : "";
  const prompt = text(item?.prompt, 3000);
  const correctAnswer = text(item?.correct_answer, 6000);
  const points = Math.max(1, Math.min(100, Math.round(Number(item?.points) || 1)));
  if (!questionType || !prompt || !correctAnswer) return null;

  let options = [];
  if (questionType === "mcq") {
    options = Array.isArray(item.options) ? item.options.map(option => text(option, 500)).filter(Boolean).slice(0, 6) : [];
    if (options.length < 3 || options.length > 6 || !options.includes(correctAnswer)) return null;
  } else if (questionType === "true_false") {
    options = ["صحيح", "خطأ"];
    if (!options.includes(correctAnswer)) return null;
  }

  const gradingRubric = questionType === "essay" ? text(item.grading_rubric, 4000) : "";
  if (questionType === "essay" && !gradingRubric) return null;

  return {
    prompt,
    question_type: questionType,
    options,
    correct_answer: correctAnswer,
    grading_mode: questionType === "essay" ? "ai" : "auto",
    grading_rubric: gradingRubric,
    points,
    sort_order: index,
  };
}

export default async function handler(req, res) {
  if (!setApiHeaders(req, res)) return res.status(403).json({ ok: false, error: "origin_not_allowed" });
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "method_not_allowed" });
  }

  const auth = await requireAdmin(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const topic = text(req.body?.topic, 1800);
  const subject = text(req.body?.subject, 120);
  const level = text(req.body?.level, 120);
  const subjectId = text(req.body?.subject_id, 80);
  let subjectRecord = null;
  if (subjectId) {
    const { data, error } = await auth.client
      .from("learning_subjects")
      .select("id,name,slug,grade_level,curriculum_year,track,is_published")
      .eq("id", subjectId)
      .eq("is_published", true)
      .maybeSingle();
    if (error || !data) return res.status(404).json({ ok: false, error: "subject_not_available", message: "المادة المحددة غير متاحة." });
    subjectRecord = data;
  }
  const arabicSubject = isArabicGradeTwoSubject(subjectRecord);
  const arabicReferences = arabicSubject
    ? await loadArabicCurriculumReferences(auth.client, subjectId, [topic, subject, level].filter(Boolean).join(" "), 6)
    : { text: "", sources: [], error: false };
  if (arabicSubject && !arabicReferences.sources.length) {
    return res.status(422).json({
      ok: false,
      error: "arabic_reference_not_found",
      message: "لم أعثر على مقطع مطابق في كتب اللغة العربية. اكتب عنوان الوحدة أو الدرس أو كلمة مميزة من الصفحة ثم أعد المحاولة.",
    });
  }
  const difficulty = DIFFICULTIES.has(req.body?.difficulty) ? req.body.difficulty : "mixed";
  const count = Math.max(1, Math.min(20, Math.round(Number(req.body?.count) || 8)));
  const types = Array.isArray(req.body?.types)
    ? [...new Set(req.body.types.filter(type => TYPES.has(type)))]
    : ["mcq", "short_answer"];
  if (topic.length < 3 || types.length === 0) {
    return res.status(400).json({ ok: false, error: "invalid_generation_settings", message: "اكتب موضوعًا واختر نوعًا واحدًا على الأقل." });
  }

  const requestedTypes = types.map(type => ({
    mcq: "اختيار من متعدد",
    true_false: "صح أو خطأ",
    short_answer: "إجابة قصيرة",
    essay: "مقالي",
  }[type])).join("، ");

  const system = [
    "أنت خبير في بناء الاختبارات التعليمية وقياس نواتج التعلم.",
    "اكتب بالعربية الفصحى الواضحة، وراعِ المستوى الدراسي المحدد.",
    "أنشئ أسئلة أصلية دقيقة وغير مكررة، تقيس الفهم والتطبيق والتحليل لا الحفظ وحده.",
    "لا تخترع حقائق علمية. إذا كان الموضوع غير محدد بما يكفي، أنشئ أسئلة عامة صالحة فقط.",
    "أخرج JSON صالحًا فقط بالشكل { questions: [...] } من دون Markdown أو نص خارج JSON.",
    "كل سؤال يجب أن يحتوي prompt وquestion_type وoptions وcorrect_answer وpoints.",
    "في MCQ أنشئ 4 اختيارات معقولة، اختيارًا صحيحًا واحدًا فقط، ومشتتات غير مضللة، ويجب أن يطابق correct_answer نص أحد الخيارات حرفيًا.",
    "في true_false اجعل options مساوية تمامًا [صحيح, خطأ] وcorrect_answer واحدة منهما.",
    "في short_answer اكتب إجابة نموذجية قصيرة ودقيقة.",
    "في essay اكتب إجابة نموذجية وعناصر تصحيح واضحة في grading_rubric، واجعل grading_mode ai.",
    "لا تضع الإجابات ضمن نص السؤال أو الاختيارات بطريقة تكشفها.",
    arabicSubject
      ? "هذه أسئلة لمادة اللغة العربية بالصف الثاني بكالوريا مصرية. ابنِ الأسئلة والإجابات النموذجية ومفاتيح التصحيح من مقتطفات كتاب الطالب بجزأيه وكتاب الأداءات والتقييمات المرفقة. غطِّ المهارات الظاهرة في المرجع مثل فهم النصوص، المفردات في السياق، التحليل الحجاجي، التذوق الأدبي والشعري، النحو والبلاغة والتعبير عندما تكون واردة في المقتطفات. لا تضف نصًا أو قاعدة أو شاهدًا غير موجود في سياق المرجع، ولا تنسخ أسئلة الكتاب حرفيًا؛ أنشئ أسئلة جديدة تقيس الفهم والتطبيق والتحليل، وأرفق في نهاية prompt بيانات المصدر والصفحة لكل مجموعة."
      : "",
  ].join("\n");

  const prompt = [
    "الموضوع: " + topic,
    subject ? "المادة: " + subject : "",
    level ? "المستوى الدراسي: " + level : "",
    "الصعوبة: " + ({ easy: "سهل", medium: "متوسط", hard: "متقدم", mixed: "متدرجة ومتنوعة" }[difficulty]),
    "عدد الأسئلة المطلوب بالضبط: " + count,
    "الأنواع المسموح بها: " + requestedTypes,
    arabicReferences.text ? "مقتطفات الكتب الرسمية للرجوع إليها:\\n" + arabicReferences.text : "",
    "وزّع الأسئلة على الأنواع المختارة بصورة متوازنة. لا تضف نوعًا غير مختار.",
    "اجعل الدرجة بين 1 و5 لكل سؤال، وراعِ صعوبة السؤال في توزيع الدرجة.",
    "أعد JSON فقط بهذه البنية: { \"questions\": [{ \"prompt\": \"...\", \"question_type\": \"mcq|true_false|short_answer|essay\", \"options\": [], \"correct_answer\": \"...\", \"grading_rubric\": \"...\", \"points\": 1 }] }",
  ].filter(Boolean).join("\n");

  try {
    const result = await generateGroqJson({ system, user: prompt, maxTokens: Math.min(6500, count * 700), task: "assessment" });
    const questions = Array.isArray(result.data?.questions)
      ? result.data.questions.map(normalizeQuestion).filter(Boolean)
      : [];
    if (questions.length !== count) {
      return res.status(502).json({
        ok: false,
        error: "incomplete_generation",
        message: "الأسئلة المولدة لم تجتز فحص الجودة. أعد المحاولة أو قلّل العدد.",
      });
    }
    return res.status(200).json({
      ok: true,
      questions,
      model: result.model,
      curriculum_sources: arabicReferences.sources,
    });
  } catch (error) {
    return sendApiError(res, error);
  }
}
