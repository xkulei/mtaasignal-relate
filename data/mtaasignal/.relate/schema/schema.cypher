CREATE FULLTEXT INDEX `report_description` FOR (n:`Report`) ON EACH [n.`description`] OPTIONS {indexConfig: {`fulltext.analyzer`: 'standard-no-stop-words',`fulltext.eventually_consistent`: false}};
CREATE VECTOR INDEX `report_embedding` FOR (n:`Report`) ON (n.`embedding`) OPTIONS {indexConfig: {`vector.default_search_expansion_factor`: 3.0,`vector.dimensions`: 384,`vector.hnsw.ef_construction`: 100,`vector.hnsw.m`: 16,`vector.quantization.type`: 'BINARY',`vector.similarity_function`: 'COSINE'}};
CREATE CONSTRAINT `action_id` FOR (n:`Action`) REQUIRE (n.`id`) IS UNIQUE;
CREATE CONSTRAINT `evidence_public_id` FOR (n:`Evidence`) REQUIRE (n.`publicId`) IS UNIQUE;
CREATE CONSTRAINT `facility_id` FOR (n:`Facility`) REQUIRE (n.`id`) IS UNIQUE;
CREATE CONSTRAINT `hazard_id` FOR (n:`Hazard`) REQUIRE (n.`id`) IS UNIQUE;
CREATE CONSTRAINT `place_id` FOR (n:`Place`) REQUIRE (n.`id`) IS UNIQUE;
CREATE CONSTRAINT `report_id` FOR (n:`Report`) REQUIRE (n.`id`) IS UNIQUE;
