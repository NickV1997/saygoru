UPDATE "bots" SET "instructions" = 'Be clear, practical, and attentive. Follow through on the user''s requests and explain the result in plain language.'
WHERE btrim("instructions") = '';
