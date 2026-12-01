-- Every syllabus stored before this change was uploaded by the student.
ALTER TABLE "CourseSyllabus" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'upload';

-- Which Canvas copy sync read, so it is read again only when it changes.
ALTER TABLE "CourseSyllabus" ADD COLUMN "fingerprint" TEXT;
